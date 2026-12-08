import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, brotliDecompress, constants } from "node:zlib";

const compress = promisify(brotliCompress);
const decompress = promisify(brotliDecompress);
const maxCompressedBytes = 8 * 1024 * 1024;
export const maxSnapshotBytes = 64 * 1024 * 1024;
const maxRevisionLag = 500;

async function optionalQuery(client, text, values) {
  await client.query("SAVEPOINT projection_cache");
  try {
    return await client.query(text, values);
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT projection_cache");
    console.warn("Supabase projection cache unavailable", error.code || "query");
    return null;
  } finally {
    await client.query("RELEASE SAVEPOINT projection_cache");
  }
}

export function createProjectionCache(namespace, layout, payloadFormat) {
  const table = `${namespace}.projection_cache`;
  const layoutKey = createHash("sha256")
    .update(JSON.stringify(["brotli-tuples-v1", layout, payloadFormat]))
    .digest("hex");

  return {
    async available(client) {
      const { rows: [status] } = await client.query(
        `SELECT to_regclass($1) IS NOT NULL AS available`,
        [table],
      );
      return status.available;
    },

    async read(client, state) {
      const result = await optionalQuery(
        client,
        `SELECT revision, encode(snapshot, 'base64') AS snapshot FROM ${table}
         WHERE singleton=true AND store_id=$1 AND layout_key=$2
           AND revision BETWEEN greatest(0, $3::bigint - $4::bigint) AND $3::bigint`,
        [state.store_id, layoutKey, state.revision, maxRevisionLag],
      );
      const row = result?.rows[0];
      if (!row) return null;
      try {
        const snapshot = await decompress(Buffer.from(row.snapshot, "base64"), {
          maxOutputLength: maxSnapshotBytes,
        });
        const records = JSON.parse(snapshot.toString());
        if (!Array.isArray(records)) throw new Error("Invalid snapshot format");
        return { revision: row.revision, records, payloadBytes: row.snapshot.length };
      } catch {
        console.warn("Supabase projection cache is unreadable");
        return null;
      }
    },

    async write(client, state, records) {
      let snapshot;
      try {
        const json = Buffer.from(JSON.stringify(records));
        if (json.length > maxSnapshotBytes) return;
        snapshot = await compress(json, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
        });
      } catch {
        console.warn("Supabase projection cache could not be saved");
        return;
      }
      if (snapshot.length > maxCompressedBytes) return;
      await optionalQuery(
        client,
        `INSERT INTO ${table}(singleton,store_id,layout_key,revision,snapshot)
         VALUES(true,$1,$2,$3,$4)
         ON CONFLICT(singleton) DO UPDATE SET store_id=excluded.store_id,
           layout_key=excluded.layout_key,revision=excluded.revision,snapshot=excluded.snapshot`,
        [state.store_id, layoutKey, state.revision, snapshot],
      );
    },
  };
}
