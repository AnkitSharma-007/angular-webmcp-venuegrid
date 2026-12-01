const pad2 = (n: number): string => String(n).padStart(2, '0');

/** `venuegrid-audit-20270115-080000.json`, in local time, so the name matches the clock on screen. */
export function auditFileName(at: number): string {
  const d = new Date(at);
  const day = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  const time = `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `venuegrid-audit-${day}-${time}.json`;
}

/**
 * Saves the audit log as a file: an object URL on a temporary link, released right after the click so
 * the browser keeps no copy of the data. Loaded on demand, because nothing needs it until someone
 * presses Export.
 */
export function downloadAuditJson(json: string, at: number): void {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = auditFileName(at);
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // One task later, so every browser has started reading the file before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
