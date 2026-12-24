import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
    matchesKey,
    SelectList,
    truncateToWidth,
    visibleWidth,
    wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { S } from "./i18n.ts";

interface Navigation {
    selected?: string;
    actions?: string[];
}

function navigate(
    list: SelectList,
    key: string,
    done: (value?: string) => void,
) {
    if (matchesKey(key, "left")) return done();
    if (matchesKey(key, "escape")) return done(S.close);
    if (matchesKey(key, "right") || matchesKey(key, "enter")) {
        const item = list.getSelectedItem();
        if (item) list.onSelect?.(item);
        return;
    }
    list.handleInput(key);
}

export function selectDetails(
    ctx: ExtensionContext,
    title: string,
    options: () => string[],
    signal: AbortSignal,
    pending?: Promise<boolean | undefined>,
    nav: Navigation = {},
) {
    if (!ctx.ui.custom) return ctx.ui.select(title, options(), { signal });
    return ctx.ui.custom<string | undefined>((tui, theme, _, done) => {
        let disposed = false;
        let width = 80;
        const cancel = () => done(undefined);
        const close = () => done(S.close);
        const accent = (text: string) => theme.fg("accent", text);
        const muted = (text: string) => theme.fg("muted", text);
        function build(selected?: string) {
            const items = options().flatMap((value) => {
                const label = value.startsWith("─ ") ? accent(value) : value;
                return wrapTextWithAnsi(label, Math.max(1, width - 6)).map(
                    (line) => ({ value, label: line }),
                );
            });
            const list = new SelectList(items, 12, {
                selectedPrefix: accent,
                selectedText: accent,
                description: muted,
                scrollInfo: muted,
                noMatch: muted,
            });
            if (selected)
                list.setSelectedIndex(
                    Math.max(
                        0,
                        items.findIndex((item) => item.value === selected),
                    ),
                );
            list.onSelect = ({ value }) => {
                if (!nav.actions || nav.actions.includes(value)) done(value);
            };
            list.onCancel = close;
            return list;
        }
        let list = build(nav.selected);
        signal.addEventListener("abort", cancel, { once: true });
        void pending?.then((updated) => {
            if (!updated || disposed || signal.aborted) return;
            list = build(list.getSelectedItem()?.value);
            tui.requestRender();
        });
        function border(text: string, top: boolean) {
            const content = truncateToWidth(text, Math.max(0, width - 5));
            const rule = "─".repeat(
                Math.max(0, width - visibleWidth(content) - 5),
            );
            return truncateToWidth(
                muted(top ? "╭─ " : "╰─ ") +
                    content +
                    muted(` ${rule}${top ? "╮" : "╯"}`),
                width,
            );
        }
        return {
            capturesViewportInput: true,
            render(columns) {
                if (width !== columns) {
                    width = columns;
                    list = build(list.getSelectedItem()?.value);
                }
                const hints =
                    visibleWidth(S.keys) + 5 <= width
                        ? S.keys
                        : "↑↓  → Enter  ←  Esc";
                return [
                    border(accent(title), true),
                    ...list
                        .render(Math.max(1, width - 2))
                        .map((line) => truncateToWidth(` ${line}`, width)),
                    border(muted(hints), false),
                ];
            },
            handleInput: (key) => navigate(list, key, done),
            handleMouse: (event) =>
                event.y > 0 && event.y < event.height - 1
                    ? list.handleMouse({
                          ...event,
                          x: event.x - 1,
                          y: event.y - 1,
                          height: event.height - 2,
                      })
                    : undefined,
            invalidate: () => list.invalidate(),
            dispose() {
                disposed = true;
                signal.removeEventListener("abort", cancel);
            },
        };
    });
}
