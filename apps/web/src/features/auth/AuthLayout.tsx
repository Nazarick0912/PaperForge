import { BookOpen } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";

function Wordmark() {
  return (
    <div className="flex items-center gap-2.5 text-base font-semibold tracking-tight">
      <span className="flex size-8 items-center justify-center rounded-lg bg-pf-primary text-white">
        <BookOpen aria-hidden="true" className="size-4" />
      </span>
      PaperForge
    </div>
  );
}

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-pf-bg lg:grid lg:grid-cols-[42%_1fr]">
      <aside className="relative hidden overflow-hidden bg-pf-sidebar px-10 py-8 text-white lg:block">
        <Wordmark />
        <div
          aria-hidden="true"
          className="absolute top-[48%] left-[12%] min-h-[40rem] w-[83%] rounded-t-xl border border-pf-border bg-pf-surface px-[8%] py-10 font-[Cambria,Georgia,serif] text-pf-text"
        >
          <div className="border-b border-pf-border pb-4">
            <p className="text-2xl font-bold">Data Structures</p>
            <p className="mt-1 text-sm">Time allowed: 2 hours</p>
          </div>
          <div className="mt-6 grid grid-cols-[auto_1fr_auto] gap-x-3 gap-y-4 text-sm leading-6">
            <span>1.</span>
            <p>(a) State the property that every node in a binary search tree must satisfy.</p>
            <span>[2]</span>
            <span />
            <p>
              (b) Insert 42, 17, 63, 8 and 29 into an empty binary search tree, in that order. Draw
              the tree.
            </p>
            <span>[5]</span>
            <span />
            <p>(c) Give the order in which an in-order traversal visits these nodes.</p>
            <span>[3]</span>
          </div>
        </div>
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

export function PasswordInput(props: Omit<ComponentProps<typeof Input>, "type">) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <Input {...props} type={visible ? "text" : "password"} className="pr-18" />
      <Button
        variant="ghost"
        size="sm"
        className="absolute inset-y-1 right-1 px-2 py-0"
        aria-label="Show password"
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? "Hide" : "Show"}
      </Button>
    </div>
  );
}
