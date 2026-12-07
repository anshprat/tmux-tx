// txui colors: Slack's "Raspberry Beret" theme in dark mode (Slack → Preferences
// → Appearance → Slack themes). Read from the Slack web app on 2026-12-07: its
// --dt_color-* CSS variables, plus pixels sampled from a screenshot where Slack
// mixes a variable with the background. Each value names its Slack source.
//
// Slack paints the rail and the sidebar on a raspberry/aubergine gradient
// (#300005 ↔ #431349). txui draws it as a top-to-bottom gradient, row by row.

export const theme = {
  // Rail: the window gradient where it shows in Slack's left rail.
  railTop: "#3b1040",
  railBottom: "#2b0005",
  // Other servers' tiles: --dt_color-theme-surf-inv-ter (8% #efe1f5) on the rail.
  tile: "#451c3b",

  // Sidebar: the gradient under --dt_color-theme-surf-inv-sec (60% #101214).
  sideTop: "#221126",
  sideBottom: "#1d0d14",
  // "Find a conversation" box: --dt_color-theme-surf-inv-ter on the sidebar.
  sideField: "#322237",
  sideBright: "#f8f8f8", // --dt_color-theme-content-inv-pry
  sideText: "#bca8c2", // --dt_color-theme-content-inv-sec (80% #e3ceeb) on the sidebar
  sideFaint: "#95829a", // --dt_color-theme-content-inv-ter (60% #e3ceeb) on the sidebar

  // Selected channel: .p-channel_sidebar__channel--selected
  selected: "#b41541", // --dt_color-theme-base-hgl-1
  selectedText: "#f7dce4", // --dt_color-theme-content-hgl-1
  // Mention badge: .p-channel_sidebar__badge
  badge: "#e68ba7", // --dt_color-theme-base-imp
  badgeText: "#300005", // --dt_color-theme-content-imp
  // Active presence dot: .c-presence--active
  presence: "#bc80ce", // --dt_color-theme-base-inv-hgl-2

  // Message pane (dark mode)
  main: "#1a1d21", // --dt_color-base-pry
  raised: "#212428", // --dt_color-base-ter (message box, menus, dialogs)
  line: "#363a3e", // --dt_color-otl-ter (30% #797c81) on the message pane
  bright: "#f8f8f8", // --dt_color-content-pry
  text: "#d1d2d3", // message text (.p-client_workspace color)
  muted: "#9a9b9e", // --dt_color-content-ter
  faint: "#797c81", // --dt_color-otl-pry
  link: "#2ba5ce", // --dt_color-content-hgl-1 (.c-link)
  green: "#3daa7c", // --dt_color-content-hgl-2
  danger: "#d3305d", // --dt_color-base-inv-imp
  dangerText: "#de678a", // --dt_color-content-imp
} as const

/** The color a fraction t (0 to 1) of the way from color a to color b. */
export function mix(a: string, b: string, t: number): `#${string}` {
  const k = Math.max(0, Math.min(1, t))
  const ch = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
  let out: `#${string}` = "#"
  for (let i = 0; i < 3; i++) {
    const v = Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * k)
    out = `${out}${v.toString(16).padStart(2, "0")}`
  }
  return out
}
