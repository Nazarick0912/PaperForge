import { BookOpen } from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";

import { Button, TextField } from "../../components/studio";

function Wordmark() {
  return (
    <div className="flex items-center gap-2.5 text-base font-semibold tracking-tight">
      <span className="flex size-8 items-center justify-center rounded-lg bg-ed-accent text-white">
        <BookOpen aria-hidden="true" className="size-4" />
      </span>
      PaperForge
    </div>
  );
}

export function AuthLayout({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    const previous = document.title;
    document.title = title + " · PaperForge";
    return () => {
      document.title = previous;
    };
  }, [title]);

  return (
    <main className="ed-root min-h-screen bg-ed-canvas lg:grid lg:grid-cols-[42%_1fr]">
      <aside className="relative hidden overflow-hidden bg-ed-board px-10 py-8 text-white lg:block">
        <Wordmark />
      </aside>
      <div className="flex min-h-screen justify-center px-6 py-10 lg:items-center">
        <div className="w-full max-w-sm">
          <div className="mb-10 lg:hidden">
            <Wordmark />
          </div>
          {children}
        </div>
      </div>
    </main>
  );
}

export function PasswordInput(props: Omit<ComponentProps<typeof TextField>, "type">) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <TextField {...props} type={visible ? "text" : "password"} className="pr-18" />
      <Button
        variant="ghost"
        compact
        className="absolute inset-y-1 right-1 min-h-0 min-w-0 px-2 py-0"
        aria-label="Show password"
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? "Hide" : "Show"}
      </Button>
    </div>
  );
}
