/**
 * Design tokens for antd (desktop and shared widgets). The same values are
 * mirrored as CSS variables in ui.css (`--brand`, `--surface`, …) for the
 * hand-written styles and antd-mobile.
 */
export const BRAND = '#c2185b'

const FONT = "'Be Vietnam Pro', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"

export const theme = {
  token: {
    colorPrimary: BRAND,
    colorInfo: BRAND,
    colorLink: BRAND,
    colorSuccess: '#22884a',
    colorWarning: '#d98a00',
    colorError: '#d23f3a',
    colorText: '#1e1820',
    colorTextSecondary: '#6c6470',
    colorTextTertiary: '#9d949f',
    colorBorder: '#e6dfdf',
    colorBorderSecondary: '#efe9e8',
    colorBgLayout: '#f7f4f2',
    colorFillAlter: '#fcfaf9',
    colorFillTertiary: '#f5f1f1',
    fontFamily: FONT,
    fontSize: 14,
    borderRadius: 12,
    borderRadiusLG: 16,
    borderRadiusSM: 8,
    controlHeight: 38,
    boxShadowTertiary: '0 1px 2px rgba(64, 24, 44, 0.04), 0 2px 10px -2px rgba(64, 24, 44, 0.06)',
    motionDurationMid: '0.22s',
  },
  components: {
    Layout: { siderBg: 'transparent', headerBg: 'transparent', headerHeight: 72, bodyBg: 'transparent' },
    Menu: {
      itemBorderRadius: 12,
      itemHeight: 40,
      itemMarginInline: 12,
      itemSelectedBg: '#c2185b',
      itemSelectedColor: '#ffffff',
      itemHoverBg: '#fbf1f5',
      itemColor: '#4a4250',
      groupTitleColor: '#b0a6ae',
      groupTitleFontSize: 11,
      iconSize: 18,
      collapsedIconSize: 18,
    },
    Card: { headerFontSize: 15, headerHeight: 56, headerHeightSM: 46 },
    Table: { headerBg: '#fcfaf9', headerColor: '#9d949f', headerSplitColor: 'transparent', rowHoverBg: '#fdf6f9', cellPaddingBlock: 14, cellPaddingInline: 16 },
    Button: { fontWeight: 600, primaryShadow: '0 6px 16px -6px rgba(194, 24, 91, 0.55)', defaultShadow: 'none', paddingInline: 18 },
    Segmented: { itemSelectedBg: '#ffffff', trackBg: '#f1ebec', itemColor: '#6c6470' },
    Tabs: { itemColor: '#6c6470', inkBarColor: BRAND, titleFontSize: 14 },
    Modal: { titleFontSize: 18 },
    Tag: { defaultBg: '#f5f1f1' },
    Statistic: { contentFontSize: 26 },
    Input: { activeShadow: '0 0 0 3px rgba(194, 24, 91, 0.1)' },
    Select: { activeOutlineColor: 'rgba(194, 24, 91, 0.1)' },
    Drawer: { footerPaddingBlock: 12 },
  },
}
