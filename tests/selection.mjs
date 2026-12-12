// Select the actual manuscript text, including runs and protected objects.
// Wait for the UI to recognise the selection before invoking a tool. On a
// phone the floating toolbar stays mounted but its actions move to the footer.
export async function selectLine(line) {
  await line.scrollIntoViewIfNeeded();
  await line.evaluate((el) => {
    el.closest('.manuscript').focus({ preventScroll: true });
    getSelection().selectAllChildren(el);
  });
  await line.page().locator('.selection-tools').waitFor({ state: 'attached' });
}
