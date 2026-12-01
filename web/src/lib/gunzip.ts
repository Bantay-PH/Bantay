/** The bytes of a fetched `.gz` file, inflated. Some servers inflate `.gz` files themselves; then the body is returned as it is. */
export async function gunzipMaybe(r: Response): Promise<Uint8Array> {
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return buf; // server already inflated it
  const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(ds).arrayBuffer());
}
