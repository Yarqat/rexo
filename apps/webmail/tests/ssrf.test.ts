import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchRemoteImage, isPublicAddress, parseSafeUrl, resolvePublic, UnsafeUrlError, type Resolver } from "@/lib/server/ssrf";

describe("isPublicAddress", () => {
  it("refuses every private, loopback, link-local and reserved IPv4 range", () => {
    for (const ip of [
      "127.0.0.1", "127.255.255.254", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1",
      "169.254.169.254", "0.0.0.0", "0.1.2.3", "100.64.0.1", "100.127.255.255", "192.0.0.1", "192.0.2.5",
      "198.18.0.1", "198.51.100.7", "203.0.113.25", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("allows ordinary public IPv4 addresses, including the edges next to private ranges", () => {
    for (const ip of ["1.1.1.1", "8.8.8.8", "9.255.255.255", "11.0.0.0", "172.15.255.255", "172.32.0.0", "192.167.255.255", "192.169.0.0", "100.63.255.255", "100.128.0.0", "223.255.255.255"]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });

  it("refuses private, loopback, link-local and reserved IPv6 ranges", () => {
    for (const ip of ["::1", "::", "fe80::1", "fe80::1%eth0", "fc00::1", "fd12:3456:789a::1", "ff02::1", "fec0::1", "2001:db8::1", "2001::1", "64:ff9b:1::1", "100::1", "::2"]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("looks inside IPv6 addresses that carry an IPv4 address", () => {
    for (const ip of ["::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "2002:7f00:1::1", "2002:c0a8:101::1", "2002:a00:1::"]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    expect(isPublicAddress("::ffff:8.8.8.8")).toBe(true);
    expect(isPublicAddress("64:ff9b::808:808")).toBe(true);
  });

  it("allows global IPv6 addresses", () => {
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
    expect(isPublicAddress("2a00:1450:4001:81b::200e")).toBe(true);
  });

  it("refuses anything that is not an IP address", () => {
    for (const value of ["", "localhost", "example.org", "1.2.3", "999.1.1.1", "1.1.1.1.1", "g::1"]) {
      expect(isPublicAddress(value), value).toBe(false);
    }
  });
});

describe("parseSafeUrl", () => {
  it("accepts ordinary web addresses", () => {
    expect(parseSafeUrl("https://cdn.example.com/a/b.png?x=1").hostname).toBe("cdn.example.com");
    expect(parseSafeUrl("http://images.example.org/a.gif").protocol).toBe("http:");
  });

  it("refuses everything else", () => {
    for (const url of [
      "ftp://example.com/a.png",
      "file:///etc/passwd",
      "gopher://example.com/",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "https://user:pass@example.com/a.png",
      "https://example.com:6379/",
      "http://example.com:8080/a.png",
      "http://localhost/a.png",
      "http://LOCALHOST./a.png",
      "http://redis/",
      "http://dovecot:143/",
      "http://postfix/",
      "http://api/api/v1/health",
      "http://service.internal/a.png",
      "http://printer.local/a.png",
      "http://foo.localhost/a.png",
      "http://127.0.0.1/a.png",
      "http://127.1/a.png",
      "http://2130706433/a.png",
      "http://0x7f000001/a.png",
      "http://0177.0.0.1/a.png",
      "http://0/a.png",
      "http://[::1]/a.png",
      "http://[::ffff:127.0.0.1]/a.png",
      "http://[fe80::1]/a.png",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/a.png",
      "http://192.168.0.10/a.png",
      "http://172.17.0.1/a.png",
      "not a url",
      "",
    ]) {
      expect(() => parseSafeUrl(url), url).toThrow(UnsafeUrlError);
    }
  });
});

describe("resolvePublic", () => {
  const to = (...addresses: string[]): Resolver => async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

  it("returns a public address", async () => {
    await expect(resolvePublic(new URL("https://cdn.example.com/a.png"), to("93.184.216.34"))).resolves.toEqual({ address: "93.184.216.34", family: 4 });
  });

  it("refuses a public-looking name that resolves to a private address", async () => {
    for (const address of ["127.0.0.1", "10.0.0.8", "169.254.169.254", "172.18.0.3", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
      await expect(resolvePublic(new URL("https://rebind.example.com/a.png"), to(address)), address).rejects.toThrow(UnsafeUrlError);
    }
  });

  it("refuses a name when any one of its addresses is private", async () => {
    await expect(resolvePublic(new URL("https://mixed.example.com/a.png"), to("93.184.216.34", "10.0.0.8"))).rejects.toThrow(UnsafeUrlError);
  });

  it("refuses a name that does not resolve", async () => {
    await expect(resolvePublic(new URL("https://nowhere.example.com/a.png"), to())).rejects.toThrow(UnsafeUrlError);
    await expect(
      resolvePublic(new URL("https://nowhere.example.com/a.png"), async () => {
        throw new Error("ENOTFOUND");
      }),
    ).rejects.toThrow(UnsafeUrlError);
  });
});

describe("fetchRemoteImage", () => {
  let server: http.Server;
  let port = 0;
  let hits = 0;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("never connects to a server on this machine, by address or by name", async () => {
    await expect(fetchRemoteImage(`http://127.0.0.1:${port}/a.png`)).rejects.toThrow(UnsafeUrlError);
    await expect(fetchRemoteImage("http://127.0.0.1/a.png")).rejects.toThrow(UnsafeUrlError);
    await expect(fetchRemoteImage("http://localhost/a.png")).rejects.toThrow(UnsafeUrlError);
    // A name under the attacker's control that points back at us.
    await expect(fetchRemoteImage("http://rebind.example.com/a.png", { resolver: async () => [{ address: "127.0.0.1", family: 4 }] })).rejects.toThrow(UnsafeUrlError);
    expect(hits).toBe(0);
  });
});
