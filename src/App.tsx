import { AppShell } from "./app/AppShell";
import { useSplashScreen } from "./app/useSplashScreen";

export default function App() {
  useSplashScreen();
  return <AppShell />;
}
