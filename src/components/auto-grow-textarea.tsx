"use client";

/**
 * Auto-growing prompt box for long briefs: starts one line tall, grows
 * with the text (capped, then scrolls), Enter submits/asks,
 * Shift+Enter adds a newline, and a character counter appears as the
 * 4000-char server limit approaches so a long brief is never silently
 * truncated. Controlled (value+onChange+onEnter) for the Urbis panel,
 * uncontrolled (name, inside a <form>) for the build-project chat —
 * Enter then submits the enclosing form.
 */
import { forwardRef, useEffect, useRef, useState } from "react";

export const PROMPT_MAX_CHARS = 4000;
const COUNTER_FROM = 3400;
const MAX_HEIGHT = 192;

export const AutoGrowTextarea = forwardRef<HTMLTextAreaElement, {
  value?: string;
  onChange?: (value: string) => void;
  /** Enter (without Shift). Omit inside a form to submit it instead. */
  onEnter?: () => void;
  name?: string;
  placeholder?: string;
  ariaLabel: string;
  required?: boolean;
  className?: string;
}>(function AutoGrowTextarea(
  { value, onChange, onEnter, name, placeholder, ariaLabel, required, className },
  forwardedRef
) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const [uncontrolled, setUncontrolled] = useState("");
  const text = value ?? uncontrolled;

  const resize = () => {
    const el = innerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  };
  useEffect(resize, [text]);

  return (
    <span className="relative block min-w-0 flex-1">
      <textarea
        ref={(el) => {
          innerRef.current = el;
          if (typeof forwardedRef === "function") forwardedRef(el);
          else if (forwardedRef) forwardedRef.current = el;
        }}
        name={name}
        value={text}
        required={required}
        rows={1}
        maxLength={PROMPT_MAX_CHARS}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => {
          if (value === undefined) setUncontrolled(e.target.value);
          onChange?.(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (onEnter) onEnter();
          else e.currentTarget.form?.requestSubmit();
        }}
        className={`w-full resize-none ${className ?? ""}`}
      />
      {text.length >= COUNTER_FROM && (
        <span
          aria-live="polite"
          className={`pointer-events-none absolute bottom-1.5 right-2.5 rounded px-1 text-[11px] font-medium ${
            text.length >= PROMPT_MAX_CHARS - 100
              ? "bg-red-50 text-red-700"
              : "bg-white/85 text-slate-500"
          }`}
        >
          {text.length.toLocaleString("en-IN")} / {PROMPT_MAX_CHARS.toLocaleString("en-IN")}
        </span>
      )}
    </span>
  );
});
