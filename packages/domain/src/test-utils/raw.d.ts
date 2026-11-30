// Types for Vite `?raw` imports in domain tests (file contents as a string; no @types/node in this package).
declare module '*?raw' {
  const content: string;
  export default content;
}
