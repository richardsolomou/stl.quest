/** `items` in consecutive batches of at most `size`, such as the rows one statement or request may carry. */
export function chunks<Item>(items: readonly Item[], size: number) {
  const batches: Item[][] = []
  for (let start = 0; start < items.length; start += size) batches.push(items.slice(start, start + size))
  return batches
}
