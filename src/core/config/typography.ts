export function typographyCss(root: '.ab-root' | ':root') {
  return `
${root}{
  --ab-font:"SF Pro Text","SF Pro Display","PingFang SC","HarmonyOS Sans SC","MiSans",
    "Noto Sans SC","Microsoft YaHei UI","Microsoft YaHei","Inter",-apple-system,
    BlinkMacSystemFont,"Segoe UI",sans-serif;
  --ab-mono:"JetBrains Mono","Cascadia Mono","SF Mono",SFMono-Regular,Menlo,Consolas,
    "Liberation Mono","DejaVu Sans Mono",ui-monospace,monospace;
  font-family:var(--ab-font);
  font-variant-numeric:tabular-nums;
  font-variant-ligatures:none;
}
${root} :is(button,input,select,option,textarea){
  font-family:inherit;
  font-variant-numeric:inherit;
  font-variant-ligatures:inherit;
}
${root} :is(pre,code,kbd,samp){
  font-family:var(--ab-mono);
  font-variant-numeric:tabular-nums;
}
`
}
