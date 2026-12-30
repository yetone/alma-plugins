# Changelog

## 1.3.1

- Use the platform URL opener (`open` on macOS, `start` on Windows, `xdg-open` on Linux) when jumping to the handed-off Freehand chat, rather than calling `open` on every platform; log opener errors instead of leaving them unhandled.
- Add a full English README section and document the `language` setting.

## 1.3.0

- Add Chinese and English UI copy and prompt strings following Alma's language, plus an optional `language` setting override (`auto`, `zh`, `en`).

## 1.2.1

- Deduplicate handoffs by resolved source thread ID instead of sharing one global `"__active__"` key.
