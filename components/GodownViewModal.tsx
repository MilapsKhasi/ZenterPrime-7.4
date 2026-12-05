import React, { useState, useMemo, useEffect } from 'react';
import {
  Plus,
  Search,
  Package,
  FolderPlus,
  Loader2,
  X,
  Lock,
  Trash2,
  AlertCircle
} from 'lucide-react';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { formatCurrency } from '../utils/helpers';
import { GodownImportedEntry } from '../utils/godownStorage';

interface GodownViewModalProps {
  isOpen: boolean;
  godown: any | null;
  isReadOnly: boolean;
  entries: GodownImportedEntry[];
  stockItems: any[];
  stockGroups: any[];
  loadingData: boolean;
  onClose: () => void;
  onOpenImport: () => void;
  onRemoveItem: (itemId: string) => Promise<void>;
  onRemoveGroup: (groupId: string) => Promise<void>;
  onRemoveAll: () => Promise<void>;
}

export const GodownViewModal: React.FC<GodownViewModalProps> = ({
  isOpen,
  godown,
  isReadOnly,
  entries,
  stockItems,
  stockGroups,
  loadingData,
  onClose,
  onOpenImport,
  onRemoveItem,
  onRemoveGroup,
  onRemoveAll
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [confirmRemoveAllOpen, setConfirmRemoveAllOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSearchQuery('');
      setConfirmRemoveAllOpen(false);
      setError(null);
    }
  }, [isOpen, godown?.id]);

  const stockItemById = useMemo(() => {
    const map = new Map<string, any>();
    stockItems.forEach((item) => {
      if (item?.id) map.set(String(item.id), item);
    });
    return map;
  }, [stockItems]);

  const groupNameById = useMemo(() => {
    const map = new Map<string, string>();
    stockGroups.forEach((g) => {
      if (g?.id) map.set(String(g.id), g.name);
    });
    return map;
  }, [stockGroups]);

  // Separate directly imported items vs group-imported items
  const resolved = useMemo(() => {
    const directItems: { entry: GodownImportedEntry; item: any }[] = [];
    const groupSectionsMap = new Map<
      string,
      { groupId: string; groupName: string; items: { entry: GodownImportedEntry; item: any }[] }
    >();

    entries.forEach((entry) => {
      const item = stockItemById.get(String(entry.itemId));
      if (!item) return;

      if (entry.sourceType === 'group' && entry.groupId) {
        const gid = String(entry.groupId);
        const gName = groupNameById.get(gid) || entry.groupName || 'Stock Group';
        const existing = groupSectionsMap.get(gid) || {
          groupId: gid,
          groupName: gName,
          items: []
        };
        existing.items.push({ entry, item });
        groupSectionsMap.set(gid, existing);
      } else {
        directItems.push({ entry, item });
      }
    });

    directItems.sort((a, b) => String(a.item.name || '').localeCompare(String(b.item.name || '')));
    const groupSections = Array.from(groupSectionsMap.values())
      .map((sec) => ({
        ...sec,
        items: [...sec.items].sort((a, b) =>
          String(a.item.name || '').localeCompare(String(b.item.name || ''))
        )
      }))
      .sort((a, b) => a.groupName.localeCompare(b.groupName));

    return {
      directItems,
      groupSections,
      totalCount: directItems.length + groupSections.reduce((sum, s) => sum + s.items.length, 0)
    };
  }, [entries, stockItemById, groupNameById]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return resolved;

    const matchesItem = (item: any) =>
      String(item.name || '').toLowerCase().includes(q) ||
      String(item.alias || '').toLowerCase().includes(q) ||
      String(item.hsn || '').toLowerCase().includes(q) ||
      String(item.sku || '').toLowerCase().includes(q);

    const directItems = resolved.directItems.filter(({ item }) => matchesItem(item));
    const groupSections = resolved.groupSections
      .map((sec) => {
        if (sec.groupName.toLowerCase().includes(q)) return sec;
        return {
          ...sec,
          items: sec.items.filter(({ item }) => matchesItem(item))
        };
      })
      .filter((sec) => sec.items.length > 0);

    return {
      directItems,
      groupSections,
      totalCount: directItems.length + groupSections.reduce((sum, s) => sum + s.items.length, 0)
    };
  }, [resolved, searchQuery]);

  const handleRemoveSingleItem = async (itemId: string) => {
    if (isReadOnly || removingKey) return;
    setRemovingKey(`item:${itemId}`);
    setError(null);
    try {
      await onRemoveItem(itemId);
    } catch (err: any) {
      setError(err?.message || 'Failed to remove item from godown.');
    } finally {
      setRemovingKey(null);
    }
  };

  const handleRemoveWholeGroup = async (groupId: string) => {
    if (isReadOnly || removingKey) return;
    setRemovingKey(`group:${groupId}`);
    setError(null);
    try {
      await onRemoveGroup(groupId);
    } catch (err: any) {
      setError(err?.message || 'Failed to remove group from godown.');
    } finally {
      setRemovingKey(null);
    }
  };

  const handleConfirmRemoveAll = async () => {
    if (isReadOnly || removingKey) return;
    setConfirmRemoveAllOpen(false);
    setRemovingKey('all');
    setError(null);
    try {
      await onRemoveAll();
    } catch (err: any) {
      setError(err?.message || 'Failed to remove all items and groups from godown.');
    } finally {
      setRemovingKey(null);
    }
  };

  const renderItemRows = (rows: { entry: GodownImportedEntry; item: any }[]) => (
    <table className="w-full text-left border-collapse min-w-[560px]">
      <thead>
        <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
          <th className="py-3 px-4 w-12 text-center border-r border-slate-200 dark:border-slate-700">
            Sr
          </th>
          <th className="py-3 px-4">Item Name</th>
          <th className="py-3 px-4">HSN / SKU</th>
          <th className="py-3 px-4 text-right">Stock</th>
          <th className="py-3 px-4 text-right">Rate</th>
          {!isReadOnly && <th className="py-3 px-4 text-center w-24">Action</th>}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs text-slate-700 dark:text-slate-300">
        {rows.map(({ item }, idx) => {
          const itemIdStr = String(item.id);
          const isRemoving = removingKey === `item:${itemIdStr}`;
          return (
            <tr
              key={itemIdStr}
              className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
            >
              <td className="py-3 px-4 text-center font-mono text-slate-400 border-r border-slate-100 dark:border-slate-800">
                {idx + 1}
              </td>
              <td className="py-3 px-4">
                <div className="font-semibold text-slate-900 dark:text-white uppercase">
                  {item.name}
                </div>
                {item.alias && (
                  <div className="text-[11px] text-slate-400 mt-0.5">{item.alias}</div>
                )}
              </td>
              <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">
                {item.hsn || item.sku || '-'}
              </td>
              <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                {Number(item.in_stock || 0)} {item.unit || 'PCS'}
              </td>
              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {formatCurrency(item.selling_price || item.rate || 0)}
              </td>
              {!isReadOnly && (
                <td className="py-3 px-4 text-center">
                  <button
                    type="button"
                    disabled={Boolean(removingKey)}
                    onClick={() => handleRemoveSingleItem(itemIdStr)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 cursor-pointer"
                    title="Remove item from this godown"
                  >
                    {isRemoving ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <X className="w-3 h-3" />
                    )}
                    <span>Remove</span>
                  </button>
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={godown ? `${godown.name} — Godown Items` : 'View Godown'}
        maxWidth="max-w-4xl"
        skipEscWarning={true}
      >
        <div className="p-6 space-y-5 bg-white dark:bg-slate-900">
          {error && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Godown Summary & Header Action Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                {godown?.contact_person && (
                  <>
                    <span>
                      In-charge:{' '}
                      <strong className="text-slate-800 dark:text-slate-200">
                        {godown.contact_person}
                      </strong>
                    </span>
                    <span>•</span>
                  </>
                )}
                <span>
                  Total Items:{' '}
                  <strong className="font-mono text-slate-900 dark:text-white tabular-nums">
                    {resolved.totalCount}
                  </strong>
                </span>
                {resolved.groupSections.length > 0 && (
                  <>
                    <span>•</span>
                    <span>
                      Groups:{' '}
                      <strong className="font-mono text-slate-900 dark:text-white tabular-nums">
                        {resolved.groupSections.length}
                      </strong>
                    </span>
                  </>
                )}
              </div>
              {godown?.location && (
                <p className="text-xs text-slate-500 dark:text-slate-400">{godown.location}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!isReadOnly && resolved.totalCount > 0 && (
                <button
                  type="button"
                  disabled={Boolean(removingKey)}
                  onClick={() => setConfirmRemoveAllOpen(true)}
                  className="px-3.5 py-2 rounded-md border border-rose-200 dark:border-rose-800/80 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  title="Remove all groups and items from this godown"
                >
                  {removingKey === 'all' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  <span>Remove All</span>
                </button>
              )}

              <button
                type="button"
                disabled={isReadOnly}
                onClick={onOpenImport}
                className={`px-4 py-2 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 shadow-sm ${
                  isReadOnly
                    ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                    : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
                }`}
                title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'Import items or groups'}
              >
                {isReadOnly ? <Lock className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Import Items / Groups</span>
              </button>
            </div>
          </div>

          {/* Search inside godown */}
          {resolved.totalCount > 0 && (
            <div className="relative w-full sm:max-w-xs">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search items or groups..."
                className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
          )}

          {/* Content: Empty State | Scrollable list with overlapping sticky group headers */}
          {loadingData && stockItems.length === 0 ? (
            <div className="h-48 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : resolved.totalCount === 0 ? (
            <div className="border border-dashed border-slate-200 dark:border-slate-800 rounded-xl py-12 px-6 text-center space-y-3 bg-slate-50/60 dark:bg-slate-800/20">
              <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
                <Package className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  No Items in {godown?.name}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                  Import individual items or stock groups into this godown to track warehouse stock.
                </p>
              </div>
              {!isReadOnly && (
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-white hover:bg-primary-dark rounded-md text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Import Items / Groups</span>
                </button>
              )}
            </div>
          ) : filtered.totalCount === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-xl">
              No items or groups in this godown match "{searchQuery}".
            </div>
          ) : (
            <div className="relative max-h-[52vh] overflow-y-auto custom-scrollbar border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900">
              {/* Directly Imported Items: rendered directly without a group header */}
              {filtered.directItems.length > 0 && (
                <div className="overflow-x-auto">{renderItemRows(filtered.directItems)}</div>
              )}

              {/* Group-Imported Items: sticky headers at top-0 with increasing z-index so each new group header overlaps the previous sticky group header */}
              {filtered.groupSections.map((section, sectionIdx) => {
                const isRemovingGroup = removingKey === `group:${section.groupId}`;
                const hasPrecedingContent =
                  filtered.directItems.length > 0 || sectionIdx > 0;
                return (
                  <React.Fragment key={section.groupId}>
                    <div
                      style={{ zIndex: 20 + sectionIdx }}
                      className={`sticky top-0 px-4 py-2.5 bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 shadow-[0_1px_2px_rgba(15,23,42,0.06)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.35)] ${
                        hasPrecedingContent
                          ? 'border-t border-slate-200 dark:border-slate-700'
                          : ''
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FolderPlus className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                        <h4 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wide truncate">
                          {section.groupName}
                        </h4>
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                          ({section.items.length}{' '}
                          {section.items.length === 1 ? 'item' : 'items'})
                        </span>
                      </div>

                      {!isReadOnly && (
                        <button
                          type="button"
                          disabled={Boolean(removingKey)}
                          onClick={() => handleRemoveWholeGroup(section.groupId)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 cursor-pointer shrink-0"
                          title={`Remove all items of ${section.groupName} from this godown`}
                        >
                          {isRemovingGroup ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Trash2 className="w-3 h-3" />
                          )}
                          <span>Remove Group</span>
                        </button>
                      )}
                    </div>

                    <div className="overflow-x-auto">{renderItemRows(section.items)}</div>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-700 rounded-md cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={confirmRemoveAllOpen}
        onClose={() => setConfirmRemoveAllOpen(false)}
        onConfirm={handleConfirmRemoveAll}
        title="Remove All Items & Groups"
        message={`Are you sure you want to remove all ${resolved.totalCount} imported items and groups from "${godown?.name}"? Your stock register and stock groups will not be affected.`}
      />
    </>
  );
};

export default GodownViewModal;
