// Archived routines and checks: listed, restored or deleted.
import type { ArchivedItem } from '@pwt/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ChevronDown, ChevronRight, CircleDot, FileCode2, ListOrdered, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { relativeTime } from '../lib/format.ts';
import { useAction } from '../lib/queries.ts';
import { useToast } from '../lib/toast.tsx';
import { ConfirmDialog } from './Modal.tsx';
import { Badge, Button } from './ui.tsx';

const KIND = {
  flow: { icon: CircleDot, label: 'Recorded' },
  spec: { icon: FileCode2, label: 'Code' },
  check: { icon: ListOrdered, label: 'Check' },
};

/**
 * Archives through `archive` and offers "Undo" in the toast. Archived items
 * leave the lists (and can't run) but stay in workspace/archive.
 */
export function useArchive<A extends unknown[]>(archive: (...args: A) => Promise<ArchivedItem>) {
  const qc = useQueryClient();
  const toast = useToast();
  return useAction(async (...args: A) => {
    const item = await archive(...args);
    await qc.invalidateQueries({ queryKey: ['workspace'] });
    toast.success(`Archived “${item.name}”`, {
      label: 'Undo',
      onClick: () =>
        void api
          .restoreArchived(item.path)
          .then(() => qc.invalidateQueries({ queryKey: ['workspace'] }))
          .catch((err) => toast.error((err as Error).message)),
    });
    return item;
  });
}

/** The archived items of a page, collapsed by default: restore or delete for good. */
export function ArchivedPanel({ items, what }: { items: ArchivedItem[]; what: string }) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<ArchivedItem>();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['workspace'] });
  const restore = useAction(async (item: ArchivedItem) => {
    await api.restoreArchived(item.path);
    await refresh();
  }, { success: 'Restored' });
  const remove = useAction(async (item: ArchivedItem) => {
    await api.deleteArchived(item.path);
    await refresh();
  }, { success: 'Deleted permanently' });

  if (items.length === 0) return null;
  return (
    <section className="panel archived">
      <button className="archived__head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <Archive size={14} />
        <span className="grow">
          Archived {what} <span className="faint">{items.length}</span>
        </span>
        <span className="faint archived__hint">hidden, not run; kept in workspace/archive/</span>
      </button>
      {open && (
        <table className="table">
          <tbody>
            {items.map((item) => {
              const { icon: Icon, label } = KIND[item.kind];
              return (
                <tr key={item.path}>
                  <td>
                    <div className="row" style={{ gap: 8 }}>
                      <Icon size={14} className="faint" />
                      <span className="item-title">{item.name}</span>
                      <Badge>{label}</Badge>
                    </div>
                    <div className="mono faint" style={{ fontSize: 'var(--text-xs)', marginLeft: 22 }}>
                      archive/{item.path} · archived {relativeTime(item.archivedAt)}
                    </div>
                  </td>
                  <td className="cell-actions">
                    <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDeleting(item)}>
                      Delete…
                    </Button>{' '}
                    <Button size="sm" icon={ArchiveRestore} loading={restore.isPending && restore.variables?.[0] === item} onClick={() => restore.mutate([item])}>
                      Restore
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete permanently?"
          confirm="Delete permanently"
          icon={Trash2}
          danger
          busy={remove.isPending}
          onClose={() => setDeleting(undefined)}
          onConfirm={() => remove.mutate([deleting], { onSuccess: () => setDeleting(undefined) })}
        >
          <p style={{ margin: 0 }}>
            “{deleting.name}” (<code>archive/{deleting.path}</code>) will be deleted. This can’t be undone.
          </p>
          <p className="faint" style={{ margin: 0 }}>
            Past runs stay in Runs.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
