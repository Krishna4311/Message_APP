import { AppMark } from "./AppMark";

export function LaunchScreen({ status }: { status: string }) {
  return (
    <main className="app-loading" role="status">
      <AppMark />
      <strong>Message Grid</strong>
      <span>{status}</span>
    </main>
  );
}
