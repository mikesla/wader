// Read-only access to Hedera through the public mirror node.
// Everything a report says about a pool comes through these calls,
// so a buyer can repeat them and get the same numbers.

import { decodeFunctionResult, encodeFunctionData, type Abi, type Hex } from "viem";

export const MIRROR_URL = "https://testnet.mirrornode.hedera.com";

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(MIRROR_URL + path);
  if (!response.ok) throw new Error(`Mirror node answered ${response.status} for ${path}`);
  return (await response.json()) as T;
}

export async function contractCall(to: string, abi: Abi, functionName: string, args: unknown[] = []): Promise<unknown> {
  const data = encodeFunctionData({ abi, functionName, args });
  const response = await fetch(MIRROR_URL + "/api/v1/contracts/call", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, data, estimate: false, block: "latest" }),
  });
  if (!response.ok) throw new Error(`Contract call ${functionName} on ${to} failed with ${response.status}`);
  const body = (await response.json()) as { result: Hex };
  return decodeFunctionResult({ abi, functionName, data: body.result });
}

export type MirrorLog = { timestamp: string; topics: Hex[]; data: Hex; transaction_hash: string };

// Logs of one contract with a given first topic, oldest first, inside a time
// window in whole seconds. Stops at `cap` logs and says so.
export async function contractLogs(
  address: string,
  topic0: Hex,
  fromSec: number,
  toSec: number,
  cap: number,
): Promise<{ logs: MirrorLog[]; truncated: boolean }> {
  const logs: MirrorLog[] = [];
  let path: string | null =
    `/api/v1/contracts/${address}/results/logs?limit=100&order=asc&topic0=${topic0}` +
    `&timestamp=gte:${fromSec}&timestamp=lte:${toSec}`;
  while (path) {
    const page: { logs: MirrorLog[]; links?: { next?: string | null } } = await getJson(path);
    logs.push(...page.logs);
    if (logs.length >= cap) return { logs: logs.slice(0, cap), truncated: true };
    path = page.links?.next ?? null;
  }
  return { logs, truncated: false };
}

export async function contractId(address: string): Promise<string> {
  const body = await getJson<{ contract_id: string }>(`/api/v1/contracts/${address}`);
  return body.contract_id;
}
