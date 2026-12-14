/**
 * Design tokens for antd (desktop and shared widgets). The same values are
 * mirrored as CSS variables in index.css (`--brand`, `--surface`, …) for the
 * hand-written styles and antd-mobile.
 */
export const BRAND = '#c2185b'

const FONT = "'Be Vietnam Pro', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"

export const theme = {
  token: {
    colorPrimary: BRAND,
    colorInfo: BRAND,
    colorLink: BRAND,
    colorSuccess: '#2e9d6a',
    colorWarning: '#e08a00',
    colorError: '#d9363e',
    colorText: '#1f1a24',
    colorTextSecondary: '#6b6473',
    colorTextTertiary: '#958e9c',
    colorBorder: '#e4dfe7',
    colorBorderSecondary: '#efebf1',
    colorBgLayout: '#f6f4f8',
    colorFillAlter: '#faf8fb',
    fontFamily: FONT,
    fontSize: 14,
    borderRadius: 10,
    borderRadiusLG: 14,
    borderRadiusSM: 8,
    controlHeight: 36,
    boxShadowTertiary: '0 1px 2px rgba(31, 26, 36, 0.04), 0 1px 3px rgba(31, 26, 36, 0.05)',
  },
  components: {
    Layout: { siderBg: '#ffffff', headerBg: 'rgba(255,255,255,0.85)', headerHeight: 64, bodyBg: '#f6f4f8' },
    Menu: {
      itemBorderRadius: 10,
      itemHeight: 38,
      itemMarginInline: 10,
      itemSelectedBg: '#fce4ec',
      itemSelectedColor: BRAND,
      itemHoverBg: '#f7f2f6',
      groupTitleColor: '#958e9c',
      groupTitleFontSize: 11,
      iconSize: 16,
    },
    Card: { headerFontSize: 15, headerHeight: 52, headerHeightSM: 44 },
    Table: { headerBg: '#faf8fb', headerColor: '#6b6473', headerSplitColor: 'transparent', rowHoverBg: '#fcf7fa', cellPaddingBlock: 12, cellPaddingInline: 12 },
    Button: { fontWeight: 500, primaryShadow: '0 2px 6px rgba(194, 24, 91, 0.25)', defaultShadow: 'none' },
    Segmented: { itemSelectedBg: '#ffffff', trackBg: '#f1edf3' },
    Tabs: { itemColor: '#6b6473' },
    Modal: { titleFontSize: 17 },
    Tag: { defaultBg: '#f5f2f6' },
    Statistic: { contentFontSize: 26 },
  },
}
