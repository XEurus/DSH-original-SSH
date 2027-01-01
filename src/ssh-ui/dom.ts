/** Shared DOM primitives for the local plugin and the remote sidebar script. */

/**
 * @param tag - HTML element to create.
 * @param className - Optional shadow stylesheet class.
 * @param text - Optional plain text.
 * @returns A detached element.
 */
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

const paths = {
  computer: 'M3 2.5h10q1 0 1 1v7q0 1-1 1H3q-1 0-1-1v-7q0-1 1-1ZM8 11.5v2M5.5 13.5h5',
  terminal: 'M3 2.5h10q1.5 0 1.5 1.5v8q0 1.5-1.5 1.5H3q-1.5 0-1.5-1.5V4Q1.5 2.5 3 2.5ZM4.5 6l2 2-2 2m4 0h3',
  switch: 'm5 6 3-3 3 3m-6 4 3 3 3-3',
  close: 'm4 4 8 8M12 4l-8 8',
  check: 'm2.5 8 3.5 3.5 7.5-7.5',
  add: 'M8 2.5v11M2.5 8h11',
  search: 'M11.5 6.75a4.75 4.75 0 1 0-9.5 0 4.75 4.75 0 0 0 9.5 0Zm-1.25 3.5L14 14',
  refresh: 'M13.5 2.5v4h-4M13.5 6.5A5.6 5.6 0 1 0 13 11',
  back: 'M14 8H2.5m5-5-5 5 5 5',
  more: 'M3 8h.01m4.99 0h.01m4.99 0h.01',
}

/**
 * @param name - Fixed artwork drawn on the sidebar's 16px grid.
 * @returns An icon labelled by its surrounding control.
 */
export function icon(name: keyof typeof paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}

/** Device names and connection states visible in both views. */
export const statusText = {
  en: {
    devices: 'Devices', local: 'This computer', connecting: 'Connecting…',
    connected: 'Connected', reconnecting: 'Reconnecting…', error: 'Disconnected',
  },
  zh: {
    devices: '设备', local: '本机', connecting: '正在连接…',
    connected: '已连接', reconnecting: '正在重新连接…', error: '已断开',
  },
}
