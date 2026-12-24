export type UiTheme = 'classic' | 'black'

export function readUiTheme(): UiTheme {
  return localStorage.getItem('dc_uiTheme') === 'black' ? 'black' : 'classic'
}

export function applyUiTheme(theme: UiTheme): void {
  localStorage.setItem('dc_uiTheme', theme)
  document.documentElement.setAttribute('data-ui-theme', theme)
  window.dispatchEvent(new Event('dc:uiThemeChanged'))
}
