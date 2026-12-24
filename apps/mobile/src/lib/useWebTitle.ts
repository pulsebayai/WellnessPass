// 14 (plan S9, S11 ruling R11; ux §0.9): page title of a screen in the web app. Native build: a no-op (calls no React
// hook). `null` = this component sets no title now.
export function useWebTitle(_title: string | null): void {}
