# Vendored design-system files

Copies of the shared SUC design system from the parent workspace's `prime-branch-design/`
(source of truth: `prime-branch-design/design-system/`). They are vendored so this repository
builds on its own (for example on Vercel), where the parent workspace is not available.

Do not edit these copies. Change the originals, then refresh from the repository root:

```sh
SRC=../prime-branch-design
cp "$SRC/design-system/suc-components.css" vendor/prime-branch-design/design-system/
cp "$SRC/design-system/foundations/tokens.css" vendor/prime-branch-design/design-system/foundations/
cp "$SRC"/design-system/components/{base,shell,headers,buttons,cards,badges,tables,forms,lists,feedback}.css vendor/prime-branch-design/design-system/components/
cp "$SRC/assets/suc-logo.png" vendor/prime-branch-design/assets/
# Header image: the CSS url() resolves from src/app/globals.css after postcss-import inlining.
cp "$SRC/assets/Untitled20.png" assets/
```
