import { useEffect, useMemo, useRef, useState } from "react";

export default function ComboBoxCell({
  value,
  options = [],
  onChange,
  onKeyDown,
  placeholder = "",
  ariaLabel,
  uppercase = false,
  centered = false,
  compact = false,
}) {
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [dropdownStyle, setDropdownStyle] = useState(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  const containerRef = useRef(null);
  const inputRef = useRef(null);
  const menuRef = useRef(null);

  const filteredOptions = useMemo(() => {
    if (showAll) return options;
    const q = String(value ?? "").trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => opt.toLowerCase().includes(q));
  }, [options, value, showAll]);

  const updatePosition = () => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuMaxHeight = 208; // ~13rem
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < menuMaxHeight && rect.top > spaceBelow;

    setDropdownStyle({
      position: "fixed",
      left: `${Math.max(4, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 190) - 4))}px`,
      width: `${Math.max(rect.width, 190)}px`,
      ...(openUpward
        ? { bottom: `${window.innerHeight - rect.top + 2}px` }
        : { top: `${rect.bottom + 2}px` }),
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const handleOutsideClick = (e) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target) &&
        menuRef.current &&
        !menuRef.current.contains(e.target)
      ) {
        setOpen(false);
        setHighlightedIndex(-1);
      }
    };

    const handleScrollOrResize = (e) => {
      if (menuRef.current && menuRef.current.contains(e.target)) return;
      updatePosition();
    };

    document.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("resize", handleScrollOrResize);
    window.addEventListener("scroll", handleScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, true);
    };
  }, [open]);

  const handleSelect = (opt) => {
    onChange(uppercase ? String(opt).toUpperCase() : opt);
    setOpen(false);
    setShowAll(false);
    setHighlightedIndex(-1);
    inputRef.current?.focus();
  };

  const handleToggleButton = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (open && showAll) {
      setOpen(false);
      setShowAll(false);
      setHighlightedIndex(-1);
    } else {
      setShowAll(true);
      setOpen(true);
      setHighlightedIndex(-1);
      inputRef.current?.focus();
    }
  };

  const handleInputKeyDown = (e) => {
    if (open) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        setShowAll(false);
        setHighlightedIndex(-1);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (filteredOptions.length > 0) {
          setHighlightedIndex((prev) =>
            prev < filteredOptions.length - 1 ? prev + 1 : 0
          );
        }
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (filteredOptions.length > 0) {
          setHighlightedIndex((prev) =>
            prev > 0 ? prev - 1 : filteredOptions.length - 1
          );
        }
        return;
      }
      if (e.key === "Enter" && highlightedIndex >= 0 && filteredOptions[highlightedIndex]) {
        e.preventDefault();
        handleSelect(filteredOptions[highlightedIndex]);
        return;
      }
      if (e.key === "Tab") {
        setOpen(false);
        setShowAll(false);
        setHighlightedIndex(-1);
      }
    }
    onKeyDown?.(e);
  };

  return (
    <div ref={containerRef} className="relative flex items-center w-full h-full min-h-[28px]">
      <input
        ref={inputRef}
        type="text"
        className={`w-full h-full min-h-[28px] border-0 bg-transparent outline-none leading-[1.25] text-slate-950 py-1 focus:bg-blue-50 focus:shadow-[inset_0_0_0_1.5px_#3b82f6] ${
          compact ? "text-[9.5px] pl-1 pr-4 font-semibold" : "text-[10.5px] pl-1.5 pr-5"
        } ${uppercase ? "uppercase" : ""} ${centered ? "text-center" : ""}`}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        autoComplete="off"
        onFocus={() => {
          setShowAll(false);
          setOpen(true);
        }}
        onChange={(e) => {
          const nextVal = uppercase ? e.target.value.toUpperCase() : e.target.value;
          onChange(nextVal);
          setShowAll(false);
          setOpen(true);
          setHighlightedIndex(-1);
        }}
        onKeyDown={handleInputKeyDown}
      />
      <button
        type="button"
        tabIndex={-1}
        onMouseDown={handleToggleButton}
        title="Show dropdown options"
        aria-label={`Toggle ${ariaLabel} options`}
        className="absolute right-0.5 top-1/2 -translate-y-1/2 w-4 h-5 inline-flex items-center justify-center rounded text-slate-500 hover:text-blue-700 hover:bg-blue-100/80 cursor-pointer print:hidden"
      >
        <svg
          className={`w-2.5 h-2.5 transition-transform ${open ? "rotate-180" : ""}`}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2.5 4.5L6 8l3.5-3.5" />
        </svg>
      </button>

      {open && dropdownStyle && (
        <div
          ref={menuRef}
          style={dropdownStyle}
          className="z-[90] max-h-52 overflow-y-auto bg-white border border-slate-300 rounded-md shadow-xl print:hidden"
          role="listbox"
        >
          <div className="sticky top-0 bg-slate-100 px-2 py-1 text-[9.5px] font-bold text-slate-600 border-b border-slate-200 flex items-center justify-between gap-2">
            <span>{showAll ? "All Options" : "Select or type"}</span>
            <span className="tabular-nums">{filteredOptions.length}</span>
          </div>
          {filteredOptions.length === 0 ? (
            <div className="px-2.5 py-2 text-[10px] text-slate-500">
              No matching option — custom text will be kept
            </div>
          ) : (
            filteredOptions.map((opt, idx) => {
              const isSelected = String(value ?? "").trim().toLowerCase() === opt.toLowerCase();
              const isHighlighted = idx === highlightedIndex;
              return (
                <button
                  key={`${opt}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(opt);
                  }}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  className={`w-full text-left px-2.5 py-1.5 text-[10.5px] leading-[1.25] border-b border-slate-100 last:border-b-0 cursor-pointer break-words ${
                    isHighlighted
                      ? "bg-blue-100 text-blue-950 font-semibold"
                      : isSelected
                      ? "bg-blue-50 text-blue-900 font-semibold"
                      : "text-slate-900 hover:bg-blue-50"
                  }`}
                >
                  {opt}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
