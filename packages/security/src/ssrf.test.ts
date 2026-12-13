import { describe, expect, it, vi } from "vitest";
import { createSafeFetch } from "./ssrf.js";

const publicDns = async () => [
  { address: "93.184.216.34" },
  { address: "2606:4700:4700::1111" },
];

describe("ingestion egress policy", () => {
  it("applies the request deadline to pending DNS resolution", async () => {
    const unresolved = () =>
      new Promise<readonly { address: string }[]>(() => {});
    const transport = vi.fn(async () => new Response("unused"));
    await expect(
      createSafeFetch(unresolved, transport, { timeoutMs: 25 })(
        "https://example.com/",
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(transport).not.toHaveBeenCalled();
  });
  it.each([
    "file:///test",
    "http://example.com/",
    "https://one:two@example.com/",
    "https://example.com:8080/",
    "https://127.0.0.1/",
    "https://2130706433/",
    "https://10.1.1.1/",
    "https://172.16.5.1/",
    "https://192.168.2.10/",
    "https://169.254.169.254/",
    "https://0.0.0.0/",
    "https://100.100.100.200/",
    "https://192.0.2.1/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[fc00::7]/",
    "https://[fe80::1]/",
    "https://[::]/",
  ])("blocks %s before transport", async (url) => {
    const transport = vi.fn(async () => new Response("unused"));
    await expect(
      createSafeFetch(publicDns, transport)(url),
    ).rejects.toMatchObject({
      code: "SSRF_BLOCKED",
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects DNS answers containing a reserved address", async () => {
    const transport = vi.fn(async () => new Response("unused"));
    const resolve = async () => [
      ...(await publicDns()),
      { address: "127.0.0.1" },
    ];
    await expect(
      createSafeFetch(resolve, transport)("https://example.com"),
    ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("checks each redirect target and accepts relative public locations", async () => {
    const transport = vi.fn(async () => new Response("result"));
    transport.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "/article" } }),
    );
    const safeFetch = createSafeFetch(publicDns, transport);
    await expect(safeFetch("https://example.com")).resolves.toMatchObject({
      bytes: Buffer.from("result"),
    });
    transport.mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: { location: "https://127.0.0.1/" },
      }),
    );
    await expect(safeFetch("https://example.com")).rejects.toMatchObject({
      code: "SSRF_BLOCKED",
    });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it("limits redirects and response size and applies caller host restrictions", async () => {
    const redirect = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: "/another" } }),
    );
    await expect(
      createSafeFetch(publicDns, redirect)("https://example.com/"),
    ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
    expect(redirect).toHaveBeenCalledTimes(4);
    await expect(
      createSafeFetch(publicDns, redirect)("https://example.com/", () => false),
    ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });

    const large = async () => new Response(new Uint8Array(15 * 1024 ** 2 + 1));
    await expect(
      createSafeFetch(publicDns, large)("https://example.com/"),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});
