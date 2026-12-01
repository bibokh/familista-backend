/// <reference types="vite/client" />

/** The platform's shared dialog (public/ui/fam-dialog.js, loaded by index.html): never the browser's confirm(). */
interface FamDialog {
  alert(o: { title?: string; message?: string }): Promise<void>;
  confirm(o: { title: string; subject?: string | null; message?: string | null; confirmLabel?: string; danger?: boolean }): Promise<boolean>;
  form(o: { title: string; message?: string; submitLabel?: string; danger?: boolean;
    fields: Array<{ name: string; label: string; type?: string; value?: string; required?: boolean; min?: number; max?: number; options?: Array<[string, string] | [string, string, boolean]> }> }): Promise<Record<string, string | number> | null>;
}
interface Window { famDialog?: FamDialog }

declare module '*.module.css' {
  const classes: { readonly [key: string]: string };
  export default classes;
}
