type ReceiveSource = (id: string) => void;

export type UploadDraft = {
  key: string;
  historyEntry?: NavigationHistoryEntry | null;
};

export function createDraftUploads() {
  const drafts = new Map<string, { receive?: ReceiveSource; pending: string[] }>();
  const draftKey = (key: string, owner: string | null) => owner + ":" + key;
  return {
    subscribe(key: string, owner: string | null, receive: ReceiveSource) {
      const name = draftKey(key, owner);
      const pending = drafts.get(name)?.pending ?? [];
      const subscription = { receive, pending: [] };
      drafts.set(name, subscription);
      for (const id of pending) receive(id);
      return () => {
        if (drafts.get(name) === subscription) drafts.delete(name);
      };
    },
    deliver(draft: UploadDraft | undefined, owner: string | null, id: string) {
      if (!draft || draft.historyEntry?.index === -1) return;
      const name = draftKey(draft.key, owner);
      const entry = drafts.get(name);
      if (entry?.receive) entry.receive(id);
      else if (entry) entry.pending.push(id);
      else {
        const waiting = { pending: [id] };
        drafts.set(name, waiting);
        draft.historyEntry?.addEventListener(
          "dispose",
          () => {
            if (drafts.get(name) === waiting) drafts.delete(name);
          },
          { once: true },
        );
      }
    },
  };
}
