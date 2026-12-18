//! バックアップと復元。
//!
//! - 書き出し：`VACUUM INTO` で、整合した単一ファイル（.cometbak。中身はSQLite）を作る。
//!   一時ファイルに書いて検証してから置き換えるので、途中で失敗しても既存のファイルは壊れない。
//! - 自動バックアップ：データフォルダの backups/ に、種類ごとに世代を保って作る。
//!   起動時（24時間に1回・7世代）／更新（マイグレーション）前（3世代）／復元前（5世代）。
//! - 復元：選んだファイルを検証して pending_restore.cometbak として置き、**次回起動時**に、
//!   現在のDBを before-restore として退避してから置き換える。動作中の接続は差し替えない。
//!
//! 時刻は UNIX ミリ秒（UTC）。ファイル名には UTC の日時を使う。時刻に依存する処理は、
//! テストで固定できるよう、時刻を引数で受け取る。

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::db::{self, migrations};
use crate::error::{AppError, AppResult};

/// バックアップファイルの拡張子（中身はSQLite）。
const EXTENSION: &str = "cometbak";
const BACKUPS_DIR: &str = "backups";
const DB_FILE: &str = "comet.db";
/// 次回起動時に適用する復元ファイル。
const PENDING_FILE: &str = "pending_restore.cometbak";
/// 復元に失敗したファイルの退避先。
const FAILED_FILE: &str = "pending_restore.failed";
/// 起動時バックアップを作る間隔の下限。
const STARTUP_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
/// バックアップとして最低限そろっているべきテーブル（最初のマイグレーションで作られるもの）。
const REQUIRED_TABLES: &[&str] = &["projects", "chapters", "scenes"];

/// 自動バックアップの種類。世代数は種類ごとに数える。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Startup,
    BeforeMigration,
    BeforeRestore,
}

impl Kind {
    const ALL: [Kind; 3] = [Kind::Startup, Kind::BeforeMigration, Kind::BeforeRestore];

    fn as_str(self) -> &'static str {
        match self {
            Kind::Startup => "startup",
            Kind::BeforeMigration => "before-migration",
            Kind::BeforeRestore => "before-restore",
        }
    }

    /// 残す世代数。
    fn keep(self) -> usize {
        match self {
            Kind::Startup => 7,
            Kind::BeforeMigration => 3,
            Kind::BeforeRestore => 5,
        }
    }

    fn from_name(name: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.as_str() == name)
    }
}

/// backups/ にある自動バックアップ1件。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub file_name: String,
    /// "startup" | "before-migration" | "before-restore"
    pub kind: String,
    /// ファイル名の日時（UNIXミリ秒・UTC）
    pub created_at: i64,
    pub size_bytes: u64,
}

/// 起動時の復元の結果。
#[derive(Debug, Clone, PartialEq)]
pub enum RestoreOutcome {
    Restored,
    Failed(String),
}

// ---- 日時とファイル名 -------------------------------------------------------

/// 1970-01-01 からの日数 → (年, 月, 日)。グレゴリオ暦。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y, m, d)
}

/// (年, 月, 日) → 1970-01-01 からの日数。
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// UNIXミリ秒 → "YYYYMMDD-HHMMSS"（UTC）。
fn format_stamp(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, mo, d) = civil_from_days(days);
    format!(
        "{y:04}{mo:02}{d:02}-{:02}{:02}{:02}",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// "YYYYMMDD" と "HHMMSS" → UNIXミリ秒（UTC）。形式が正しくなければ None。
fn parse_stamp(date: &str, time: &str) -> Option<i64> {
    if date.len() != 8
        || time.len() != 6
        || !date.bytes().chain(time.bytes()).all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let n = |s: &str| s.parse::<i64>().ok();
    let (y, mo, d) = (n(&date[0..4])?, n(&date[4..6])?, n(&date[6..8])?);
    let (h, mi, s) = (n(&time[0..2])?, n(&time[2..4])?, n(&time[4..6])?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || s > 59 {
        return None;
    }
    let days = days_from_civil(y, mo as u32, d as u32);
    Some((days * 86_400 + h * 3600 + mi * 60 + s) * 1000)
}

fn file_name(kind: Kind, secs: i64) -> String {
    format!("{}-{}.{EXTENSION}", kind.as_str(), format_stamp(secs * 1000))
}

/// 自動バックアップのファイル名から、種類と日時を取り出す。
fn parse_name(name: &str) -> Option<(Kind, i64)> {
    let stem = name.strip_suffix(&format!(".{EXTENSION}"))?;
    let mut parts = stem.rsplitn(3, '-');
    let time = parts.next()?;
    let date = parts.next()?;
    let kind = Kind::from_name(parts.next()?)?;
    Some((kind, parse_stamp(date, time)?))
}

/// 同じ秒に作ったときに上書きしないよう、空いている名前まで秒を進める。
fn unique_path(dir: &Path, kind: Kind, now_ms: i64) -> PathBuf {
    let mut secs = now_ms.div_euclid(1000);
    loop {
        let path = dir.join(file_name(kind, secs));
        if !path.exists() {
            return path;
        }
        secs += 1;
    }
}

fn backups_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(BACKUPS_DIR)
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn remove_sidecars(path: &Path) {
    for suffix in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(with_suffix(path, suffix));
    }
}

fn require_extension(path: &Path) -> AppResult<()> {
    let ok = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case(EXTENSION))
        .unwrap_or(false);
    if ok {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "バックアップファイルの拡張子は .{EXTENSION} です。"
        )))
    }
}

fn path_str(path: &Path) -> AppResult<&str> {
    path.to_str()
        .ok_or_else(|| AppError::Validation("パスに使えない文字が含まれています。".into()))
}

// ---- 検証 -------------------------------------------------------------------

/// バックアップとして使えるか検証する。使えるなら、そのデータ形式のバージョンを返す。
/// 確認するのは、SQLiteとして開けること・破損がないこと・Cometのデータであること・
/// このアプリが扱えるバージョン（これ以下）であること。ファイルは変更しない。
fn verify_backup(path: &Path) -> AppResult<i64> {
    if !path.is_file() {
        return Err(AppError::Validation(
            "バックアップファイルが見つかりません。".into(),
        ));
    }
    let unreadable = || {
        AppError::Validation(
            "このファイルは、Cometのバックアップとして読み込めません（形式が違うか、壊れています）。"
                .into(),
        )
    };
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| unreadable())?;
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|_| unreadable())?;
    if version == 0 {
        return Err(AppError::Validation(
            "このファイルは、Cometのバックアップではありません。".into(),
        ));
    }
    let latest = migrations::latest_version();
    if version > latest {
        return Err(AppError::Validation(format!(
            "このバックアップは、より新しいバージョンのCometで作成されています（データ形式 {version}、このCometの対応は {latest} まで）。Cometを最新版に更新してください。"
        )));
    }
    db::check_integrity(&conn).map_err(|e| {
        if matches!(e, AppError::Validation(_)) {
            e
        } else {
            unreadable()
        }
    })?;
    for table in REQUIRED_TABLES {
        let found: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [*table],
                |row| row.get(0),
            )
            .map_err(|_| unreadable())?;
        if found == 0 {
            return Err(AppError::Validation(
                "このファイルは、Cometのバックアップではありません（必要なデータがありません）。".into(),
            ));
        }
    }
    Ok(version)
}

// ---- 作成 -------------------------------------------------------------------

/// 現在のDBを `dest` に書き出す。一時ファイルに書いて検証し、成功したら置き換える。ファイルサイズを返す。
fn write_backup_file(conn: &Connection, dest: &Path) -> AppResult<u64> {
    let tmp = with_suffix(dest, ".tmp");
    let _ = std::fs::remove_file(&tmp); // 前回の失敗の残り（VACUUM INTO は既存ファイルを許さない）

    let made = (|| -> AppResult<u64> {
        // 保存先は文字列リテラルとして渡す（引用符は二重にして無害化する）
        let sql = format!("VACUUM INTO '{}'", path_str(&tmp)?.replace('\'', "''"));
        conn.execute_batch(&sql)?;
        verify_backup(&tmp)?;
        Ok(std::fs::metadata(&tmp)?.len())
    })();
    remove_sidecars(&tmp);

    match made {
        Ok(size) => {
            if let Err(e) = std::fs::rename(&tmp, dest) {
                let _ = std::fs::remove_file(&tmp);
                return Err(e.into());
            }
            Ok(size)
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// ユーザーが選んだ場所へのバックアップ（手動）。世代の整理は行わない。ファイルサイズを返す。
pub fn create_manual(conn: &Connection, dest: &str) -> AppResult<u64> {
    let dest = Path::new(dest);
    require_extension(dest)?;
    match dest.parent() {
        Some(parent) if !parent.as_os_str().is_empty() && !parent.is_dir() => {
            return Err(AppError::Validation(
                "保存先のフォルダが見つかりません。".into(),
            ));
        }
        _ => {}
    }
    write_backup_file(conn, dest)
}

/// backups/ にある自動バックアップ（種類つき）。新しい順。
fn entries(data_dir: &Path) -> Vec<(Kind, BackupInfo)> {
    let Ok(read) = std::fs::read_dir(backups_dir(data_dir)) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in read.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some((kind, created_at)) = parse_name(name) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        out.push((
            kind,
            BackupInfo {
                path: path.to_string_lossy().into_owned(),
                file_name: name.to_string(),
                kind: kind.as_str().to_string(),
                created_at,
                size_bytes: meta.len(),
            },
        ));
    }
    out.sort_by(|a, b| {
        b.1.created_at
            .cmp(&a.1.created_at)
            .then_with(|| b.1.file_name.cmp(&a.1.file_name))
    });
    out
}

/// 自動バックアップの一覧（新しい順）。
pub fn list_backups(data_dir: &Path) -> Vec<BackupInfo> {
    entries(data_dir).into_iter().map(|(_, info)| info).collect()
}

/// 種類ごとに、残す世代数を超えた古いものを削除する。
fn prune(data_dir: &Path, kind: Kind) {
    for (_, info) in entries(data_dir)
        .into_iter()
        .filter(|(k, _)| *k == kind)
        .skip(kind.keep())
    {
        let _ = std::fs::remove_file(&info.path);
    }
}

/// 自動バックアップを作り、世代を整理する。作ったファイルのパスを返す。
fn create_auto(conn: &Connection, data_dir: &Path, kind: Kind, now_ms: i64) -> AppResult<PathBuf> {
    let dir = backups_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = unique_path(&dir, kind, now_ms);
    write_backup_file(conn, &path)?;
    prune(data_dir, kind);
    Ok(path)
}

/// 起動時のバックアップ。作品が無いとき、または直近の起動時バックアップから24時間以内のときは作らない（None）。
pub fn startup_backup(conn: &Connection, data_dir: &Path, now_ms: i64) -> AppResult<Option<PathBuf>> {
    let has_data: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM projects)", [], |row| row.get(0))?;
    if !has_data {
        return Ok(None);
    }
    let recent = entries(data_dir)
        .into_iter()
        .any(|(kind, info)| kind == Kind::Startup && now_ms - info.created_at < STARTUP_INTERVAL_MS);
    if recent {
        return Ok(None);
    }
    create_auto(conn, data_dir, Kind::Startup, now_ms).map(Some)
}

/// 古い形式のDBを更新（マイグレーション）する前に、そのままの状態を保管する。
/// DBが無い・新規（バージョン0）・すでに最新のときは何もしない（None）。DBを開く前に呼ぶこと。
pub fn backup_before_migration(
    data_dir: &Path,
    db_path: &Path,
    now_ms: i64,
) -> AppResult<Option<PathBuf>> {
    if !db_path.is_file() {
        return Ok(None);
    }
    let conn = Connection::open(db_path)?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version == 0 || version >= migrations::latest_version() {
        return Ok(None);
    }
    create_auto(&conn, data_dir, Kind::BeforeMigration, now_ms).map(Some)
}

// ---- 復元 -------------------------------------------------------------------

/// 復元の準備。選ばれたファイルを検証し、次回起動時に適用する場所へ置く。
/// 実際の置き換えは、次回の起動時（`apply_pending_restore`）に行う。
pub fn prepare_restore(data_dir: &Path, source: &str) -> AppResult<()> {
    let source = Path::new(source);
    require_extension(source)?;
    verify_backup(source)?;

    std::fs::create_dir_all(data_dir)?;
    let pending = data_dir.join(PENDING_FILE);
    let tmp = with_suffix(&pending, ".tmp");

    let copied = std::fs::copy(source, &tmp)
        .map_err(AppError::from)
        .and_then(|_| verify_backup(&tmp)); // コピーが途中で切れていないか
    remove_sidecars(&tmp);
    if let Err(e) = copied {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(&tmp, &pending) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    let _ = std::fs::remove_file(data_dir.join(FAILED_FILE));
    Ok(())
}

/// 復元が予約されているか。
pub fn pending_restore_exists(data_dir: &Path) -> bool {
    data_dir.join(PENDING_FILE).is_file()
}

/// 予約した復元を取り消す。予約が無くてもエラーにしない。
pub fn cancel_restore(data_dir: &Path) -> AppResult<()> {
    match std::fs::remove_file(data_dir.join(PENDING_FILE)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// 現在のDBを before-restore として保管する。DBが壊れていて読めないときは、ファイルをそのまま保管する。
fn save_before_restore(data_dir: &Path, db_path: &Path, now_ms: i64) -> AppResult<()> {
    let via_sqlite = Connection::open(db_path)
        .map_err(AppError::from)
        .and_then(|conn| create_auto(&conn, data_dir, Kind::BeforeRestore, now_ms));
    if via_sqlite.is_ok() {
        return Ok(());
    }
    let dir = backups_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = unique_path(&dir, Kind::BeforeRestore, now_ms);
    std::fs::copy(db_path, &path)?;
    prune(data_dir, Kind::BeforeRestore);
    Ok(())
}

fn apply(data_dir: &Path, pending: &Path, now_ms: i64) -> AppResult<()> {
    verify_backup(pending)?;

    let db_path = data_dir.join(DB_FILE);
    let has_live = std::fs::metadata(&db_path).map(|m| m.len() > 0).unwrap_or(false);
    if has_live {
        save_before_restore(data_dir, &db_path, now_ms).map_err(|e| {
            AppError::Validation(format!(
                "復元の前に今のデータを保管できなかったため、復元を中止しました（{e}）。"
            ))
        })?;
    }

    // 今のDBを退避してから置き換える。途中で失敗したら元に戻す。
    // -wal / -shm が残ると、復元したDBに古い内容が混ざるので、必ず一緒に退避する。
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    let rollback = |moved: &[(PathBuf, PathBuf)]| {
        for (from, to) in moved.iter().rev() {
            let _ = std::fs::rename(to, from);
        }
    };
    for suffix in ["", "-wal", "-shm"] {
        let from = with_suffix(&db_path, suffix);
        if !from.exists() {
            continue;
        }
        let to = with_suffix(&db_path, &format!("{suffix}.old"));
        let _ = std::fs::remove_file(&to);
        if let Err(e) = std::fs::rename(&from, &to) {
            rollback(&moved);
            return Err(e.into());
        }
        moved.push((from, to));
    }
    if let Err(e) = std::fs::rename(pending, &db_path) {
        rollback(&moved);
        return Err(e.into());
    }
    for (_, to) in &moved {
        let _ = std::fs::remove_file(to);
    }
    Ok(())
}

/// 前回予約された復元があれば適用する。DBを開く前に呼ぶこと。予約が無ければ None。
/// 失敗したときは、今のデータのまま起動できるようにし、復元ファイルは pending_restore.failed に退避する
/// （同じ失敗を毎回繰り返さないため）。
pub fn apply_pending_restore(data_dir: &Path, now_ms: i64) -> Option<RestoreOutcome> {
    let pending = data_dir.join(PENDING_FILE);
    if !pending.is_file() {
        return None;
    }
    match apply(data_dir, &pending, now_ms) {
        Ok(()) => Some(RestoreOutcome::Restored),
        Err(e) => {
            let failed = data_dir.join(FAILED_FILE);
            let _ = std::fs::remove_file(&failed);
            if std::fs::rename(&pending, &failed).is_err() {
                let _ = std::fs::remove_file(&pending);
            }
            Some(RestoreOutcome::Failed(e.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::common::new_id;
    use crate::knowledge::project;

    const NOW: i64 = 1_800_000_000_000;
    const HOUR: i64 = 3_600_000;

    /// 使い終わったら削除する一時フォルダ。
    struct Tmp(PathBuf);

    impl Tmp {
        fn new() -> Tmp {
            let dir = std::env::temp_dir().join(format!("comet-backup-{}", new_id()));
            std::fs::create_dir_all(&dir).unwrap();
            Tmp(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn make_db(path: &Path, project_name: &str) {
        let conn = db::open(path).unwrap();
        project::create(&conn, project_name).unwrap();
    }

    fn project_names(path: &Path) -> Vec<String> {
        let conn = db::open(path).unwrap();
        project::list(&conn)
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect()
    }

    fn manual_backup(db_path: &Path, dest: &Path) {
        let conn = db::open(db_path).unwrap();
        create_manual(&conn, dest.to_str().unwrap()).unwrap();
    }

    const GARBAGE: &str = "これはデータベースではありません。";

    fn garbage() -> String {
        GARBAGE.repeat(50)
    }

    // ---- 日時とファイル名 ----

    #[test]
    fn stamps_format_and_parse() {
        assert_eq!(format_stamp(0), "19700101-000000");
        assert_eq!(format_stamp(1_000_000_000_000), "20010909-014640");
        assert_eq!(parse_stamp("20010909", "014640"), Some(1_000_000_000_000));
        assert_eq!(parse_stamp("19700101", "000000"), Some(0));
        for ms in [NOW, NOW + 86_400_000 * 59, 951_782_400_000 /* 2000-02-29 */] {
            let stamp = format_stamp(ms);
            let (date, time) = stamp.split_once('-').unwrap();
            assert_eq!(parse_stamp(date, time), Some(ms), "{stamp}");
        }
        for (date, time) in [("2026121", "031500"), ("20261308", "031500"), ("20261232", "031500"), ("20261208", "240000"), ("2026120a", "031500"), ("20261208", "03150")] {
            assert_eq!(parse_stamp(date, time), None, "{date}-{time}");
        }
    }

    #[test]
    fn backup_names_round_trip() {
        let name = file_name(Kind::Startup, 1_000_000_000);
        assert_eq!(name, "startup-20010909-014640.cometbak");
        assert_eq!(parse_name(&name), Some((Kind::Startup, 1_000_000_000_000)));
        assert_eq!(
            parse_name("before-migration-20010909-014640.cometbak"),
            Some((Kind::BeforeMigration, 1_000_000_000_000))
        );
        assert_eq!(
            parse_name("before-restore-20010909-014640.cometbak"),
            Some((Kind::BeforeRestore, 1_000_000_000_000))
        );
        for bad in [
            "memo.txt",
            "startup-20010909-014640.db",
            "other-20010909-014640.cometbak",
            "startup-2001-1.cometbak",
            "startup-20010909-014640.cometbak.tmp",
            "20010909-014640.cometbak",
        ] {
            assert_eq!(parse_name(bad), None, "{bad}");
        }
    }

    // ---- 作成と検証 ----

    #[test]
    fn manual_backup_contains_the_data_and_leaves_no_temp_file() {
        let tmp = Tmp::new();
        let live = tmp.path().join("comet.db");
        make_db(&live, "星の旅");
        let dest = tmp.path().join("手動.cometbak");

        let conn = db::open(&live).unwrap();
        let size = create_manual(&conn, dest.to_str().unwrap()).unwrap();
        drop(conn);

        assert!(size > 0);
        assert_eq!(std::fs::metadata(&dest).unwrap().len(), size);
        assert!(!tmp.path().join("手動.cometbak.tmp").exists());
        assert_eq!(verify_backup(&dest).unwrap(), migrations::latest_version());

        let copy = tmp.path().join("copy.db");
        std::fs::copy(&dest, &copy).unwrap();
        assert_eq!(project_names(&copy), vec!["星の旅".to_string()]);
    }

    #[test]
    fn manual_backup_overwrites_an_existing_file() {
        let tmp = Tmp::new();
        let live = tmp.path().join("comet.db");
        make_db(&live, "一つ目");
        let dest = tmp.path().join("b.cometbak");
        manual_backup(&live, &dest);

        let conn = db::open(&live).unwrap();
        project::create(&conn, "二つ目").unwrap();
        create_manual(&conn, dest.to_str().unwrap()).unwrap();
        drop(conn);

        let copy = tmp.path().join("copy.db");
        std::fs::copy(&dest, &copy).unwrap();
        assert_eq!(project_names(&copy).len(), 2);
        assert!(!tmp.path().join("b.cometbak.tmp").exists());
    }

    #[test]
    fn manual_backup_rejects_bad_destinations() {
        let tmp = Tmp::new();
        let conn = db::open_in_memory().unwrap();

        let wrong_ext = tmp.path().join("b.db");
        assert!(matches!(
            create_manual(&conn, wrong_ext.to_str().unwrap()).unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(!wrong_ext.exists());

        let missing_dir = tmp.path().join("no-such-dir").join("b.cometbak");
        assert!(matches!(
            create_manual(&conn, missing_dir.to_str().unwrap()).unwrap_err(),
            AppError::Validation(_)
        ));
    }

    #[test]
    fn verify_rejects_files_that_are_not_usable_backups() {
        let tmp = Tmp::new();

        assert!(matches!(
            verify_backup(&tmp.path().join("none.cometbak")).unwrap_err(),
            AppError::Validation(_)
        ));

        let text = tmp.path().join("text.cometbak");
        std::fs::write(&text, garbage().as_bytes()).unwrap();
        assert!(matches!(verify_backup(&text).unwrap_err(), AppError::Validation(_)));

        // SQLiteだがCometのものではない（バージョン0）
        let other = tmp.path().join("other.cometbak");
        Connection::open(&other)
            .unwrap()
            .execute_batch("CREATE TABLE t(x);")
            .unwrap();
        assert!(matches!(verify_backup(&other).unwrap_err(), AppError::Validation(_)));

        // バージョンはあるが、必要なテーブルが無い
        let hollow = tmp.path().join("hollow.cometbak");
        Connection::open(&hollow)
            .unwrap()
            .execute_batch("PRAGMA user_version = 1; CREATE TABLE t(x);")
            .unwrap();
        assert!(matches!(verify_backup(&hollow).unwrap_err(), AppError::Validation(_)));

        // 新しいバージョン
        let newer = tmp.path().join("newer.cometbak");
        make_db(&newer, "作品");
        Connection::open(&newer)
            .unwrap()
            .pragma_update(None, "user_version", migrations::latest_version() + 1)
            .unwrap();
        let err = verify_backup(&newer).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(err.to_string().contains("最新版に更新"));
    }

    // ---- 自動バックアップ ----

    #[test]
    fn startup_backup_runs_once_a_day_and_only_with_data() {
        let tmp = Tmp::new();
        let conn = db::open_in_memory().unwrap();

        assert_eq!(startup_backup(&conn, tmp.path(), NOW).unwrap(), None, "作品が無いときは作らない");
        assert!(list_backups(tmp.path()).is_empty());

        project::create(&conn, "作品").unwrap();
        let first = startup_backup(&conn, tmp.path(), NOW).unwrap();
        assert!(first.as_ref().unwrap().is_file());
        assert_eq!(
            startup_backup(&conn, tmp.path(), NOW + 23 * HOUR).unwrap(),
            None,
            "24時間以内は作らない"
        );
        assert!(startup_backup(&conn, tmp.path(), NOW + 25 * HOUR).unwrap().is_some());
        assert_eq!(list_backups(tmp.path()).len(), 2);
    }

    #[test]
    fn startup_backups_keep_the_newest_seven() {
        let tmp = Tmp::new();
        let conn = db::open_in_memory().unwrap();
        project::create(&conn, "作品").unwrap();
        for i in 0..9 {
            assert!(startup_backup(&conn, tmp.path(), NOW + i * 25 * HOUR).unwrap().is_some());
        }
        let list = list_backups(tmp.path());
        assert_eq!(list.len(), 7);
        assert_eq!(list[0].created_at, NOW + 8 * 25 * HOUR, "新しいものが残る");
        assert_eq!(list[6].created_at, NOW + 2 * 25 * HOUR);
    }

    #[test]
    fn generations_are_counted_per_kind() {
        let tmp = Tmp::new();
        let conn = db::open_in_memory().unwrap();
        create_auto(&conn, tmp.path(), Kind::Startup, NOW).unwrap();
        for i in 0..8 {
            create_auto(&conn, tmp.path(), Kind::BeforeRestore, NOW + i * 2000).unwrap();
        }
        for i in 0..4 {
            create_auto(&conn, tmp.path(), Kind::BeforeMigration, NOW + i * 2000).unwrap();
        }
        let list = list_backups(tmp.path());
        let count = |kind: &str| list.iter().filter(|b| b.kind == kind).count();
        assert_eq!(count("startup"), 1);
        assert_eq!(count("before-restore"), 5);
        assert_eq!(count("before-migration"), 3);
    }

    #[test]
    fn backups_made_in_the_same_second_do_not_overwrite_each_other() {
        let tmp = Tmp::new();
        let conn = db::open_in_memory().unwrap();
        let a = create_auto(&conn, tmp.path(), Kind::BeforeRestore, NOW).unwrap();
        let b = create_auto(&conn, tmp.path(), Kind::BeforeRestore, NOW).unwrap();
        assert_ne!(a, b);
        assert!(a.is_file() && b.is_file());
        assert_eq!(list_backups(tmp.path()).len(), 2);
    }

    #[test]
    fn list_ignores_unrelated_files_and_sorts_newest_first() {
        let tmp = Tmp::new();
        let conn = db::open_in_memory().unwrap();
        create_auto(&conn, tmp.path(), Kind::Startup, NOW).unwrap();
        create_auto(&conn, tmp.path(), Kind::BeforeRestore, NOW + 5000).unwrap();
        let dir = backups_dir(tmp.path());
        std::fs::write(dir.join("memo.txt"), "x").unwrap();
        std::fs::write(dir.join("startup-bad.cometbak"), "x").unwrap();
        std::fs::create_dir_all(dir.join("startup-20010909-014640.cometbak")).unwrap();

        let list = list_backups(tmp.path());
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].kind, "before-restore");
        assert_eq!(list[1].kind, "startup");
        assert!(list[0].size_bytes > 0);
        assert!(list_backups(&tmp.path().join("none")).is_empty());
    }

    #[test]
    fn backup_before_migration_only_for_older_databases() {
        let tmp = Tmp::new();
        let live = tmp.path().join("comet.db");

        assert_eq!(backup_before_migration(tmp.path(), &live, NOW).unwrap(), None, "DBが無い");

        make_db(&live, "作品");
        assert_eq!(backup_before_migration(tmp.path(), &live, NOW).unwrap(), None, "最新");

        Connection::open(&live)
            .unwrap()
            .pragma_update(None, "user_version", 3)
            .unwrap();
        let made = backup_before_migration(tmp.path(), &live, NOW).unwrap();
        assert!(made.unwrap().is_file());
        let list = list_backups(tmp.path());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].kind, "before-migration");
    }

    // ---- 復元 ----

    #[test]
    fn prepare_restore_rejects_unusable_files_and_creates_nothing() {
        let tmp = Tmp::new();
        let data = tmp.path().join("data");

        let wrong_ext = tmp.path().join("b.db");
        make_db(&wrong_ext, "作品");
        assert!(matches!(
            prepare_restore(&data, wrong_ext.to_str().unwrap()).unwrap_err(),
            AppError::Validation(_)
        ));

        let text = tmp.path().join("t.cometbak");
        std::fs::write(&text, garbage().as_bytes()).unwrap();
        assert!(matches!(
            prepare_restore(&data, text.to_str().unwrap()).unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(!pending_restore_exists(&data));
    }

    #[test]
    fn restore_replaces_the_db_and_keeps_the_previous_one_in_backups() {
        let tmp = Tmp::new();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let other = tmp.path().join("other");
        std::fs::create_dir_all(&other).unwrap();

        make_db(&data.join("comet.db"), "現在の作品");
        make_db(&other.join("comet.db"), "バックアップの作品");
        let backup = other.join("b.cometbak");
        manual_backup(&other.join("comet.db"), &backup);

        prepare_restore(&data, backup.to_str().unwrap()).unwrap();
        assert!(pending_restore_exists(&data));
        assert_eq!(project_names(&data.join("comet.db")), vec!["現在の作品".to_string()], "まだ置き換わらない");

        assert_eq!(apply_pending_restore(&data, NOW), Some(RestoreOutcome::Restored));
        assert!(!pending_restore_exists(&data));
        assert_eq!(project_names(&data.join("comet.db")), vec!["バックアップの作品".to_string()]);

        let list = list_backups(&data);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].kind, "before-restore");
        let prev = tmp.path().join("prev.db");
        std::fs::copy(&list[0].path, &prev).unwrap();
        assert_eq!(project_names(&prev), vec!["現在の作品".to_string()], "復元前のデータが残っている");

        let leftovers: Vec<String> = std::fs::read_dir(&data)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".old") || n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    #[test]
    fn restore_works_when_there_is_no_current_db() {
        let tmp = Tmp::new();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let other = tmp.path().join("other");
        std::fs::create_dir_all(&other).unwrap();
        make_db(&other.join("comet.db"), "作品");
        let backup = other.join("b.cometbak");
        manual_backup(&other.join("comet.db"), &backup);

        prepare_restore(&data, backup.to_str().unwrap()).unwrap();
        assert_eq!(apply_pending_restore(&data, NOW), Some(RestoreOutcome::Restored));
        assert_eq!(project_names(&data.join("comet.db")), vec!["作品".to_string()]);
        assert!(list_backups(&data).is_empty(), "退避するものが無い");
    }

    #[test]
    fn restore_works_even_if_the_current_db_is_corrupt_and_keeps_its_bytes() {
        let tmp = Tmp::new();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let other = tmp.path().join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(data.join("comet.db"), garbage().as_bytes()).unwrap();
        make_db(&other.join("comet.db"), "復旧する作品");
        let backup = other.join("b.cometbak");
        manual_backup(&other.join("comet.db"), &backup);

        prepare_restore(&data, backup.to_str().unwrap()).unwrap();
        assert_eq!(apply_pending_restore(&data, NOW), Some(RestoreOutcome::Restored));
        assert_eq!(project_names(&data.join("comet.db")), vec!["復旧する作品".to_string()]);

        let list = list_backups(&data);
        assert_eq!(list.len(), 1);
        assert_eq!(std::fs::read(&list[0].path).unwrap(), garbage().as_bytes());
    }

    #[test]
    fn broken_pending_file_fails_safely_and_keeps_the_current_db() {
        let tmp = Tmp::new();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        make_db(&data.join("comet.db"), "現在の作品");
        std::fs::write(data.join(PENDING_FILE), garbage().as_bytes()).unwrap();

        let outcome = apply_pending_restore(&data, NOW);
        assert!(matches!(outcome, Some(RestoreOutcome::Failed(_))));
        assert_eq!(project_names(&data.join("comet.db")), vec!["現在の作品".to_string()]);
        assert!(!pending_restore_exists(&data), "同じ失敗を繰り返さない");
        assert!(data.join(FAILED_FILE).is_file());
        assert!(list_backups(&data).is_empty());
        assert_eq!(apply_pending_restore(&data, NOW), None);
    }

    #[test]
    fn no_pending_restore_means_nothing_happens() {
        let tmp = Tmp::new();
        assert_eq!(apply_pending_restore(tmp.path(), NOW), None);
    }

    #[test]
    fn pending_restore_can_be_cancelled() {
        let tmp = Tmp::new();
        let data = tmp.path().join("data");
        let other = tmp.path().join("other");
        std::fs::create_dir_all(&other).unwrap();
        make_db(&other.join("comet.db"), "作品");
        let backup = other.join("b.cometbak");
        manual_backup(&other.join("comet.db"), &backup);

        prepare_restore(&data, backup.to_str().unwrap()).unwrap();
        assert!(pending_restore_exists(&data));
        cancel_restore(&data).unwrap();
        assert!(!pending_restore_exists(&data));
        cancel_restore(&data).unwrap();
        assert_eq!(apply_pending_restore(&data, NOW), None);
    }
}
