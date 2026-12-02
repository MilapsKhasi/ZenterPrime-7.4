import React, { useState, useEffect, useRef, useLayoutEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Plus } from 'lucide-react';
import { filterAndRankStockItems, normalizeAlias } from '../utils/itemAlias';

interface ItemSelectDropdownProps {
  value: string;
  itemId?: string | number | null;
  aliasValue?: string;
  onAliasChange?: (alias: string) => void;
  stockItems: any[];
  onSelect: (item: any) => void;
  onAddNewItem: () => void;
  onEditItem?: (item: any) => void;
  placeholder?: string;
  aliasPlaceholder?: string;
  showAliasField?: boolean;
}

const ItemSelectDropdown: React.FC<ItemSelectDropdownProps> = ({
  value,
  itemId,
  aliasValue = '',
  onAliasChange,
  stockItems,
  onSelect,
  onAddNewItem,
  onEditItem,
  placeholder = 'Select Item...',
  aliasPlaceholder = 'Enter alias...',
  showAliasField = true
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  const [coords, setCoords] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
    openUpwards: boolean;
  }>({
    left: 0,
    width: 320,
    maxHeight: 260,
    openUpwards: false
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const updatePosition = () => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const preferredHeight = 260;

    const openUpwards = spaceBelow < preferredHeight && spaceAbove > spaceBelow;
    const maxViewportWidth = Math.max(240, window.innerWidth - 20);
    const dropdownWidth = Math.min(Math.max(rect.width, showAliasField ? 340 : 280), maxViewportWidth);
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - dropdownWidth - 10));

    if (openUpwards) {
      setCoords({
        bottom: window.innerHeight - rect.top + 4,
        left,
        width: dropdownWidth,
        maxHeight: Math.min(280, Math.max(150, spaceAbove - 20)),
        openUpwards: true
      });
    } else {
      setCoords({
        top: rect.bottom + 4,
        left,
        width: dropdownWidth,
        maxHeight: Math.min(280, Math.max(150, spaceBelow - 20)),
        openUpwards: false
      });
    }
  };

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
      window.addEventListener('scroll', updatePosition, true);
      window.addEventListener('resize', updatePosition);
      return () => {
        window.removeEventListener('scroll', updatePosition, true);
        window.removeEventListener('resize', updatePosition);
      };
    }
  }, [isOpen, showAliasField]);

  const closeDropdown = () => {
    setIsOpen(false);
    setSearchTerm('');
  };

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        closeDropdown();
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const rankedMatches = useMemo(
    () => filterAndRankStockItems(stockItems, searchTerm, 'item'),
    [stockItems, searchTerm]
  );

  useEffect(() => {
    if (isOpen) {
      setHighlightedIndex(rankedMatches.length > 0 ? 0 : -1);
    }
  }, [searchTerm, isOpen, rankedMatches.length]);

  const handleOpenItem = () => {
    setIsOpen(true);
    setSearchTerm('');
    setHighlightedIndex(stockItems.length > 0 ? 0 : -1);
    setTimeout(() => {
      updatePosition();
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 20);
  };

  const handleSelectItem = (item: any) => {
    onSelect(item);
    closeDropdown();
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDropdown();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.min(prev + 1, rankedMatches.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey) {
        const target =
          highlightedIndex >= 0 && highlightedIndex < rankedMatches.length
            ? rankedMatches[highlightedIndex].item
            : rankedMatches.length > 0
              ? rankedMatches[0].item
              : null;
        closeDropdown();
        if (target) {
          if (onEditItem) onEditItem(target);
          else onSelect(target);
        }
      } else {
        if (highlightedIndex === -1) {
          closeDropdown();
          onAddNewItem();
        } else if (highlightedIndex >= 0 && highlightedIndex < rankedMatches.length) {
          handleSelectItem(rankedMatches[highlightedIndex].item);
        } else if (rankedMatches.length > 0) {
          handleSelectItem(rankedMatches[0].item);
        } else {
          closeDropdown();
          onAddNewItem();
        }
      }
    } else if (e.key === 'Tab') {
      closeDropdown();
    }
  };

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full flex ${
        showAliasField ? 'flex-col sm:flex-row min-w-[260px] sm:min-w-[380px]' : 'min-w-[200px]'
      }`}
    >
      {/* Existing Item Field */}
      <div
        tabIndex={0}
        role="button"
        aria-expanded={isOpen}
        onClick={handleOpenItem}
        onKeyDown={(e) => {
          if (!isOpen && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) {
            e.preventDefault();
            handleOpenItem();
          }
        }}
        className={`flex-1 min-w-0 ${showAliasField ? 'sm:min-w-[220px]' : ''} h-10 px-3 flex items-center justify-between cursor-pointer bg-transparent hover:bg-slate-50/50 dark:hover:bg-slate-800/50 transition-colors focus:outline-none focus:ring-1 focus:ring-primary focus:ring-inset rounded-none`}
      >
        {isOpen ? (
          <input
            ref={inputRef}
            type="text"
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              updatePosition();
            }}
            placeholder={value || placeholder}
            className="w-full h-full bg-transparent outline-none text-sm font-medium text-slate-900 dark:text-white uppercase placeholder:text-slate-400"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleSearchKeyDown}
          />
        ) : (
          <span
            className={`w-full text-sm font-medium uppercase truncate ${
              value ? 'text-slate-900 dark:text-white' : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            {value || placeholder}
          </span>
        )}
        <ChevronDown className="w-4 h-4 text-slate-400 shrink-0 ml-1 pointer-events-none" />
      </div>

      {/* Attached Free-Text Alias Field */}
      {showAliasField && (
        <div className="w-full sm:w-[160px] sm:shrink-0 h-9 sm:h-10 border-t sm:border-t-0 sm:border-l border-slate-200 dark:border-slate-700/80 bg-slate-50/40 dark:bg-slate-800/30 flex items-center">
          <span className="sm:hidden pl-3 pr-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 shrink-0 select-none">
            Alias
          </span>
          <input
            type="text"
            aria-label="Item Alias"
            value={aliasValue}
            placeholder={aliasPlaceholder}
            onFocus={() => {
              if (isOpen) closeDropdown();
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (isOpen) closeDropdown();
            }}
            onChange={(e) => {
              onAliasChange?.(e.target.value);
            }}
            className="w-full h-full px-2.5 bg-transparent outline-none text-xs font-medium text-slate-700 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:ring-1 focus:ring-primary focus:ring-inset transition-colors"
          />
        </div>
      )}

      {isOpen &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              top: coords.openUpwards ? 'auto' : `${coords.top}px`,
              bottom: coords.openUpwards ? `${coords.bottom}px` : 'auto',
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg shadow-2xl overflow-hidden flex flex-col divide-y divide-slate-100 dark:divide-slate-800"
          >
            {/* Top Option: + Add New Item */}
            <button
              type="button"
              onMouseEnter={() => setHighlightedIndex(-1)}
              onMouseDown={(e) => {
                e.preventDefault();
                closeDropdown();
                onAddNewItem();
              }}
              className={`w-full text-left px-3 py-2.5 text-xs font-bold flex items-center justify-between transition-colors sticky top-0 z-20 cursor-pointer shrink-0 border-b border-slate-200 dark:border-slate-800 ${
                highlightedIndex === -1
                  ? 'bg-emerald-100 dark:bg-emerald-900/80 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500'
                  : 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                + Add New Item
              </span>
              <span className="text-[10px] uppercase font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-900/80 px-2 py-0.5 rounded">
                Create Master
              </span>
            </button>

            {/* List of Stock Items */}
            <div className="overflow-y-auto custom-scrollbar flex-1 max-h-[220px]">
              {rankedMatches.length === 0 ? (
                <div className="px-3 py-4 text-xs text-slate-400 dark:text-slate-500 text-center italic">
                  No matching item found. Click &quot;+ Add New Item&quot; above to create it.
                </div>
              ) : (
                rankedMatches.map(({ item, matchedByAlias }, idx) => {
                  const qtyVal = item.in_stock !== undefined && item.in_stock !== null ? item.in_stock : 0;
                  const unitStr = item.unit ? ` ${item.unit}` : '';
                  const itemAlias = normalizeAlias(item.alias);
                  const isSelected =
                    itemId !== undefined && itemId !== null && String(itemId).trim() !== ''
                      ? String(item.id) === String(itemId)
                      : item.name?.toLowerCase().trim() === value?.toLowerCase().trim();
                  const isHighlighted = highlightedIndex === idx;

                  return (
                    <div
                      key={item.id}
                      ref={(el) => {
                        if (el && isHighlighted) {
                          el.scrollIntoView({ block: 'nearest' });
                        }
                      }}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (e.ctrlKey || e.metaKey) {
                          closeDropdown();
                          if (onEditItem) onEditItem(item);
                          else onSelect(item);
                        } else {
                          handleSelectItem(item);
                        }
                      }}
                      className={`px-3 py-2.5 text-xs cursor-pointer flex items-center justify-between border-b border-slate-100 dark:border-slate-800/60 transition-colors ${
                        isHighlighted
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-slate-900 dark:text-white font-semibold ring-1 ring-amber-400'
                          : isSelected
                            ? 'bg-primary/10 text-primary font-bold dark:bg-primary/20'
                            : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <div className="flex flex-col pr-2 truncate min-w-0">
                        <span className="font-semibold uppercase truncate">{item.name}</span>
                        {(itemAlias || item.sku || item.hsn) && (
                          <span className="text-[10px] text-slate-400 dark:text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 truncate">
                            {itemAlias && (
                              <span
                                className={
                                  matchedByAlias && searchTerm.trim()
                                    ? 'text-amber-700 dark:text-amber-300 font-semibold'
                                    : 'text-slate-500 dark:text-slate-400 font-medium'
                                }
                              >
                                Alias: {itemAlias}
                              </span>
                            )}
                            {(item.sku || item.hsn) && (
                              <span className="font-mono">
                                {item.sku ? `SKU: ${item.sku} ` : ''}{item.hsn ? `HSN: ${item.hsn}` : ''}
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-mono font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-0.5 rounded shrink-0 ml-auto whitespace-nowrap">
                        Stock: {qtyVal}{unitStr}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

export default ItemSelectDropdown;
