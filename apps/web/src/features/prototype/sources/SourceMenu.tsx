import { useState } from "react";
import { Ellipsis, Pencil, Trash2 } from "lucide-react";
import { deleteSource, updateSource } from "../store";
import type { Source } from "../types";
import { Button, ConfirmDialog, Dialog, IconButton, Menu, TextField } from "../ui";

export function SourceMenu({ source, afterDelete }: { source: Source; afterDelete?: () => void }) {
  const [action, setAction] = useState<"rename" | "delete" | null>(null);
  const [title, setTitle] = useState("");
  const close = () => setAction(null);
  return (
    <>
      <Menu
        label="Source actions"
        align="end"
        trigger={
          <IconButton label={"Actions for " + source.title}>
            <Ellipsis />
          </IconButton>
        }
        items={[
          {
            label: "Rename",
            icon: <Pencil />,
            onSelect: () => {
              setTitle(source.title);
              setAction("rename");
            },
          },
          {
            label: "Delete",
            icon: <Trash2 />,
            danger: true,
            disabled: source.status === "processing",
            onSelect: () => setAction("delete"),
          },
        ]}
      />
      <Dialog
        open={action === "rename"}
        title="Rename source"
        onClose={close}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" type="submit" form="rename-source" disabled={!title.trim()}>
              Rename
            </Button>
          </>
        }
      >
        <form
          id="rename-source"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) {
              updateSource(source.id, { title: title.trim() });
              close();
            }
          }}
        >
          <TextField
            label="Source title"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
        </form>
      </Dialog>
      <ConfirmDialog
        open={action === "delete"}
        title="Delete source?"
        onClose={close}
        onConfirm={() => {
          deleteSource(source.id);
          afterDelete?.();
        }}
      >
        <p className="wrap-anywhere">
          Remove “{source.title}” from the library? Your documents will stay, but their citations
          will show “Source removed”.
        </p>
      </ConfirmDialog>
    </>
  );
}
