/** Rust側 `knowledge::project::Project`（camelCase）と対応する型。 */
export interface Project {
  id: string;
  name: string;
  /** UNIXエポックからのミリ秒（UTC） */
  createdAt: number;
  updatedAt: number;
}
