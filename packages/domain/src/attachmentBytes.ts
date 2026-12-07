/** The image or video type a file name claims, from its extension. */
const NAMED_TYPE = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
} satisfies Record<string, string>;

const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The media type `name` claims when it is an image or a video. Other names claim nothing. */
export const typeFromName = (name: string): string | undefined => {
  const dot = name.lastIndexOf(".");

  if (dot <= 0 || dot === name.length - 1) return undefined;

  const extension = name.slice(dot + 1).toLowerCase();

  if (!Object.hasOwn(NAMED_TYPE, extension)) return undefined;

  // SAFETY: Object.hasOwn just proved `extension` is a key of NAMED_TYPE.
  return NAMED_TYPE[extension as keyof typeof NAMED_TYPE];
};

/** Bytes of a base64 payload, or undefined when the text is not base64. */
export const decodeBase64 = (data: string): Uint8Array | undefined => {
  const cleaned = data.replace(/=+$/u, "");

  if (cleaned.length === 0) return new Uint8Array();

  if (!/^[A-Za-z0-9+/]+$/u.test(cleaned)) return undefined;

  const out = new Uint8Array(Math.floor((cleaned.length * 3) / 4));
  let at = 0;

  for (let index = 0; index < cleaned.length; index += 4) {
    const first = ALPHA.indexOf(cleaned[index] ?? "");
    const second = ALPHA.indexOf(cleaned[index + 1] ?? "");
    const third = index + 2 < cleaned.length ? ALPHA.indexOf(cleaned[index + 2] ?? "") : 0;
    const fourth = index + 3 < cleaned.length ? ALPHA.indexOf(cleaned[index + 3] ?? "") : 0;

    if (first < 0 || second < 0 || third < 0 || fourth < 0) return undefined;

    const chunk = (first << 18) | (second << 12) | (third << 6) | fourth;

    out[at] = (chunk >> 16) & 255;
    at += 1;

    if (index + 2 < cleaned.length) {
      out[at] = (chunk >> 8) & 255;
      at += 1;
    }

    if (index + 3 < cleaned.length) {
      out[at] = chunk & 255;
      at += 1;
    }
  }

  return out.slice(0, at);
};

const starts = (bytes: Uint8Array, signature: readonly number[]) =>
  signature.every((byte, index) => bytes[index] === byte);

const ascii = (bytes: Uint8Array, from: number, length: number) => {
  let text = "";

  for (let index = from; index < from + length && index < bytes.length; index += 1) {
    text += String.fromCharCode(bytes[index] ?? 0);
  }

  return text;
};

const isFtyp = (bytes: Uint8Array) => ascii(bytes, 4, 4) === "ftyp";

/** Whether `bytes` are the image or video `mediaType` names. */
export const bytesMatchType = (mediaType: string, bytes: Uint8Array): boolean => {
  switch (mediaType) {
    case "image/png":
      return starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return starts(bytes, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return starts(bytes, [0x47, 0x49, 0x46, 0x38]);
    case "image/webp":
      return ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP";
    case "image/bmp":
      return starts(bytes, [0x42, 0x4d]);
    case "image/avif":
      return isFtyp(bytes) && (ascii(bytes, 8, 4) === "avif" || ascii(bytes, 8, 4) === "avis");
    case "image/svg+xml": {
      const text = ascii(bytes, 0, Math.min(bytes.length, 256)).trimStart().toLowerCase();

      return (
        text.startsWith("<svg") || text.startsWith("<?xml") || text.startsWith("<!doctype svg")
      );
    }

    case "video/webm":
      return starts(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
    case "video/ogg":
      return starts(bytes, [0x4f, 0x67, 0x67, 0x53]);
    case "video/mp4":
    case "video/quicktime":
      return isFtyp(bytes) || ascii(bytes, 4, 4) === "moov" || ascii(bytes, 4, 4) === "mdat";
    default:
      return true;
  }
};

/** What to tell someone when a file's name and bytes disagree. */
export const typeMismatchMessage = (name: string, mediaType: string) =>
  `Can't attach ${name}. Its name says ${mediaType}, but its bytes aren't that type.`;
