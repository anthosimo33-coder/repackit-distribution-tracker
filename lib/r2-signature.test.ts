import { describe, expect, it } from "vitest";
import {
  aCopierDansR2,
  cleR2,
  decouper,
  jetonRoute,
  jetonRouteValide,
  lienRoute,
  lireUploadId,
  presignR2,
  presignS3,
  r2Config,
  xmlFinMultipart,
  erreurSansSecret,
} from "../convex/r2Signature";

const ENV = {
  R2_ENDPOINT: "https://compte.eu.r2.cloudflarestorage.com/",
  R2_BUCKET: "videos",
  R2_ACCESS_KEY_ID: "AKIDEXEMPLE",
  R2_SECRET_ACCESS_KEY: "secret-exemple",
};

describe("presignS3 — exemple officiel AWS (« Authenticating Requests: Using Query Parameters »)", () => {
  it("retrouve la signature publiée par AWS, au caractère près", async () => {
    const url = await presignS3({
      methode: "GET",
      url: "https://examplebucket.s3.amazonaws.com/test.txt",
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      expireEnSecondes: 86400,
      maintenant: new Date("2013-05-24T00:00:00Z"),
    });
    expect(url).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt" +
        "?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
        "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request" +
        "&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host" +
        "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });
});

describe("presignR2", () => {
  const cfg = r2Config(ENV)!;
  const maintenant = new Date("2026-12-17T10:00:00Z");

  it("adresse l'objet par chemin (bucket puis clé), région auto", async () => {
    const url = await presignR2(cfg, "GET", cleR2("kg2abc"), 3600, maintenant);
    expect(url.startsWith("https://compte.eu.r2.cloudflarestorage.com/videos/fichiers/kg2abc?")).toBe(true);
    expect(url).toContain("%2F20261217%2Fauto%2Fs3%2Faws4_request");
    expect(url).toContain("X-Amz-Expires=3600");
  });

  it("signe les paramètres d'opération, rangés après X-Amz-* (ordre des octets)", async () => {
    const url = await presignR2(cfg, "POST", "fichiers/x", 600, maintenant, { uploads: "" });
    expect(url).toContain("X-Amz-SignedHeaders=host&uploads=&X-Amz-Signature=");
    const part = await presignR2(cfg, "PUT", "fichiers/x", 600, maintenant, {
      uploadId: "a/b+c",
      partNumber: "2",
    });
    expect(part).toContain("X-Amz-SignedHeaders=host&partNumber=2&uploadId=a%2Fb%2Bc&X-Amz-Signature=");
  });

  it("change de signature quand l'opération change", async () => {
    const get = await presignR2(cfg, "GET", "fichiers/x", 600, maintenant);
    const del = await presignR2(cfg, "DELETE", "fichiers/x", 600, maintenant);
    expect(get.split("X-Amz-Signature=")[1]).not.toBe(del.split("X-Amz-Signature=")[1]);
  });
});

describe("r2Config", () => {
  it("lit les quatre variables et retire la barre finale de l'adresse", () => {
    expect(r2Config(ENV)).toEqual({
      endpoint: "https://compte.eu.r2.cloudflarestorage.com",
      bucket: "videos",
      accessKeyId: "AKIDEXEMPLE",
      secretAccessKey: "secret-exemple",
    });
  });

  it("une seule variable absente → null : tout reste servi par Convex", () => {
    for (const k of Object.keys(ENV)) {
      expect(r2Config({ ...ENV, [k]: undefined })).toBeNull();
      expect(r2Config({ ...ENV, [k]: "  " })).toBeNull();
    }
    expect(r2Config({})).toBeNull();
  });

  it("refuse une adresse qui n'est pas en https, sauf la boucle locale", () => {
    expect(r2Config({ ...ENV, R2_ENDPOINT: "http://compte.r2.cloudflarestorage.com" })).toBeNull();
    expect(r2Config({ ...ENV, R2_ENDPOINT: "http://127.0.0.1.exemple.com" })).toBeNull();
    expect(r2Config({ ...ENV, R2_ENDPOINT: "http://localhost:9000/" })?.endpoint).toBe(
      "http://localhost:9000",
    );
    expect(r2Config({ ...ENV, R2_ENDPOINT: "http://127.0.0.1:3690" })).not.toBeNull();
  });
});

describe("jeton de la route /fichier", () => {
  it("est stable pour un blob, différent d'un blob à l'autre", async () => {
    const a = await jetonRoute("s1", "kg2abc");
    expect(await jetonRoute("s1", "kg2abc")).toBe(a);
    expect(await jetonRoute("s1", "kg2abd")).not.toBe(a);
    expect(await jetonRoute("s2", "kg2abc")).not.toBe(a);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("n'accepte que le jeton exact du blob", async () => {
    const j = await jetonRoute("s1", "kg2abc");
    expect(await jetonRouteValide("s1", "kg2abc", j)).toBe(true);
    expect(await jetonRouteValide("s1", "kg2abd", j)).toBe(false);
    expect(await jetonRouteValide("s2", "kg2abc", j)).toBe(false);
    const altere = `${j.slice(0, -1)}${j.endsWith("A") ? "B" : "A"}`;
    expect(await jetonRouteValide("s1", "kg2abc", altere)).toBe(false);
    expect(await jetonRouteValide("s1", "kg2abc", "")).toBe(false);
  });

  it("donne un lien sur le site Convex", () => {
    expect(lienRoute("https://x.convex.site/", "kg2abc", "jt")).toBe(
      "https://x.convex.site/fichier?id=kg2abc&s=jt",
    );
  });
});

describe("aCopierDansR2", () => {
  it("copie les vidéos, et les gros fichiers sans type", () => {
    expect(aCopierDansR2("video/mp4", 1)).toBe(true);
    expect(aCopierDansR2("video/quicktime", 1)).toBe(true);
    expect(aCopierDansR2("Video/MP4", 1)).toBe(true);
    expect(aCopierDansR2(undefined, 50 * 1024 * 1024)).toBe(true);
  });

  it("laisse les images, PDF et petits fichiers dans Convex", () => {
    expect(aCopierDansR2("image/jpeg", 50 * 1024 * 1024)).toBe(false);
    expect(aCopierDansR2("application/pdf", 1)).toBe(false);
    expect(aCopierDansR2(undefined, 1024)).toBe(false);
  });
});

describe("envoi en plusieurs parts", () => {
  it("découpe en blocs égaux, le dernier plus court, sans trou ni recouvrement", () => {
    expect(decouper(10, 4)).toEqual([
      { debut: 0, fin: 3 },
      { debut: 4, fin: 7 },
      { debut: 8, fin: 9 },
    ]);
    expect(decouper(8, 4)).toEqual([
      { debut: 0, fin: 3 },
      { debut: 4, fin: 7 },
    ]);
    expect(decouper(0, 4)).toEqual([]);
    const gros = decouper(1_000_000_007, 16 * 1024 * 1024);
    expect(gros.at(-1)!.fin).toBe(1_000_000_006);
    expect(gros.reduce((s, b) => s + b.fin - b.debut + 1, 0)).toBe(1_000_000_007);
  });

  it("lit l'identifiant d'envoi rendu par R2", () => {
    expect(
      lireUploadId(
        '<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>b</Bucket><Key>k</Key><UploadId>ABC-123</UploadId></InitiateMultipartUploadResult>',
      ),
    ).toBe("ABC-123");
    expect(lireUploadId("<Error><Code>AccessDenied</Code></Error>")).toBeNull();
  });

  it("liste les parts dans l'ordre, ETag (guillemets compris) échappé", () => {
    expect(
      xmlFinMultipart([
        { numero: 1, etag: '"aa"' },
        { numero: 2, etag: '"bb"' },
      ]),
    ).toBe(
      "<CompleteMultipartUpload>" +
        "<Part><PartNumber>1</PartNumber><ETag>&quot;aa&quot;</ETag></Part>" +
        "<Part><PartNumber>2</PartNumber><ETag>&quot;bb&quot;</ETag></Part>" +
        "</CompleteMultipartUpload>",
    );
  });
});

describe("erreurSansSecret", () => {
  it("retire la signature des URL et l'identifiant de clé", () => {
    const brut =
      "error sending request for url (http://127.0.0.1:3690/b/fichiers/kg2?X-Amz-Credential=AKID%2F2026&X-Amz-Signature=5c68b6): refused " +
      "<Error><AWSAccessKeyId>AKID</AWSAccessKeyId></Error>";
    const propre = erreurSansSecret(brut, "AKID");
    expect(propre).toBe(
      "error sending request for url (http://127.0.0.1:3690/b/fichiers/kg2?…): refused <Error><AWSAccessKeyId>…</AWSAccessKeyId></Error>",
    );
    expect(propre).not.toMatch(/Signature|AKID/);
  });
  it("laisse un message sans URL intact", () => {
    expect(erreurSansSecret("part 2 : R2 500 ", "AKID")).toBe("part 2 : R2 500 ");
  });
});
