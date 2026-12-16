const rfc3339Date = /^(\d{4})-(\d{2})-(\d{2})$/;
const rfc3339Time = /^(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)(Z|([+-])(\d{2}):(\d{2}))$/i;
const isoTime = /^(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)(Z|([+-])(\d{2})(?::?(\d{2}))?)?$/i;
const uriCharacters = /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%\x5B\x5D]*$/;
const urlPattern =
  /^(?:https?|ftp):\/\/(?:\S+(?::\S*)?@)?(?:(?!(?:10|127)(?:\.\d{1,3}){3})(?!(?:169\.254|192\.168)(?:\.\d{1,3}){2})(?!172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)(?:\.(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)*(?:\.(?:[a-z\u{00a1}-\u{ffff}]{2,})))(?::\d{2,5})?(?:\/[^\s]*)?$/iu;
const jsonPointer = /^(?:\/(?:[^~/]|~[01])*)*$/;
const relativeJsonPointer = /^(?:0|[1-9]\d*)(?:#|(?:\/(?:[^~/]|~[01])*)*)$/;
const uriTemplate =
  /^(?:(?:[^"'<>%\\^`{|}]|%[0-9a-f]{2})|\{[+#./;?&=,!@|]?(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?(?:,(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?)*\})*$/i;

export function validateOpenApiFormat(format: string, value: string): boolean | undefined {
  switch (format) {
    case "date":
      return validDate(value);
    case "time":
      return validTime(value, rfc3339Time);
    case "date-time":
      return validDateTime(value, true);
    case "iso-time":
      return validTime(value, isoTime);
    case "iso-date-time":
      return validDateTime(value, false);
    case "duration":
      return durationPattern.test(value);
    case "uri":
      return validUri(value, true);
    case "uri-reference":
      return validUri(value, false);
    case "url":
      return urlPattern.test(value);
    case "uri-template":
      return (
        !value.split("").some((character) => character.charCodeAt(0) <= 0x20) &&
        uriTemplate.test(value)
      );
    case "email":
      return emailPattern.test(value);
    case "hostname":
      return validHostname(value);
    case "ipv4":
      return validIpv4(value);
    case "ipv6":
      return validIpv6(value);
    case "regex":
      try {
        new RegExp(value);
        return true;
      } catch {
        return false;
      }
    case "uuid":
      return /^(?:urn:uuid:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
    case "json-pointer":
      return jsonPointer.test(value);
    case "json-pointer-uri-fragment":
      return value.startsWith("#") && jsonPointer.test(decodePointerFragment(value.slice(1)));
    case "relative-json-pointer":
      return relativeJsonPointer.test(value);
    case "byte":
      return value
        .split(/\r?\n/)
        .every(
          (line) =>
            line.length % 4 === 0 &&
            /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(line),
        );
    case "int32":
    case "int64":
      return true;
    case "float":
    case "double":
    case "password":
    case "binary":
      return true;
    default:
      return undefined;
  }
}

export function validateFormatBounds(
  format: string | undefined,
  value: string,
  schema: Record<string, any>,
): boolean {
  const hasBounds = [
    "formatMinimum",
    "formatMaximum",
    "formatExclusiveMinimum",
    "formatExclusiveMaximum",
  ].some((keyword) => schema[keyword] !== undefined);
  if (!hasBounds) return true;
  if (!format || !["date", "time", "date-time", "iso-time", "iso-date-time"].includes(format))
    return true;

  const compare = (bound: string): number | undefined => {
    if (format === "date") return value < bound ? -1 : value > bound ? 1 : 0;
    if (format === "date-time" || format === "iso-date-time") {
      const left = Date.parse(value);
      const right = Date.parse(bound);
      if (Number.isNaN(left) || Number.isNaN(right)) return undefined;
      if (left !== right) return left < right ? -1 : 1;
      // Date.parse truncates fractions beyond milliseconds.
      const fraction = (input: string) => input.match(/\.(\d+)/)?.[1]?.replace(/0+$/, "") ?? "";
      const a = fraction(value);
      const b = fraction(bound);
      return a < b ? -1 : a > b ? 1 : 0;
    }
    if (format === "time") {
      const left = timeSeconds(value, rfc3339Time);
      const right = timeSeconds(bound, rfc3339Time);
      return left === undefined || right === undefined
        ? undefined
        : left < right
          ? -1
          : left > right
            ? 1
            : 0;
    }
    if (format === "iso-time") {
      const left = timeSeconds(value, isoTime, false);
      const right = timeSeconds(bound, isoTime, false);
      return left === undefined || right === undefined
        ? undefined
        : left < right
          ? -1
          : left > right
            ? 1
            : 0;
    }
    return undefined;
  };

  const minimum = schema.formatMinimum;
  if (typeof minimum === "string") {
    const result = compare(minimum);
    if (result === undefined || result < 0) return false;
  }
  const exclusiveMinimum = schema.formatExclusiveMinimum;
  if (typeof exclusiveMinimum === "string") {
    const result = compare(exclusiveMinimum);
    if (result === undefined || result <= 0) return false;
  }
  const maximum = schema.formatMaximum;
  if (typeof maximum === "string") {
    const result = compare(maximum);
    if (result === undefined || result > 0) return false;
  }
  const exclusiveMaximum = schema.formatExclusiveMaximum;
  if (typeof exclusiveMaximum === "string") {
    const result = compare(exclusiveMaximum);
    if (result === undefined || result >= 0) return false;
  }
  return true;
}

function timeSeconds(value: string, expression: RegExp, useTimezone = true): number | undefined {
  if (!validTime(value, expression)) return undefined;
  const match = expression.exec(value);
  if (!match) return undefined;
  const [, hour, minute, second, timezone, sign, zoneHour = "0", zoneMinute = "0"] = match;
  const offset =
    !useTimezone || timezone?.toUpperCase() === "Z"
      ? 0
      : (sign === "+" ? 1 : -1) * (Number(zoneHour) * 60 + Number(zoneMinute));
  return (
    Date.UTC(2020, 0, 1, Number(hour), Number(minute) - offset, Number(second)) +
    Number(`0.${second.split(".")[1] ?? "0"}`) * 1000
  );
}

function validDate(value: string): boolean {
  const match = rfc3339Date.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month, 0);
  const daysInMonth = date.getUTCDate();
  return day <= daysInMonth;
}

const durationPattern = /^P(?!$)((\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?|((\d+)W)?)$/;
const emailPattern =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

function validTime(value: string, expression: RegExp): boolean {
  const match = expression.exec(value);
  if (!match) return false;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3].slice(0, 2));
  const zoneHour = Number(match[6] ?? 0);
  const zoneMinute = Number(match[7] ?? 0);
  if (hour > 23 || minute > 59 || zoneHour > 23 || zoneMinute > 59) return false;
  if (second < 60) return true;
  if (second >= 61) return false;
  const zoneSign = match[5] === "-" ? -1 : 1;
  const utcMinutes = hour * 60 + minute - (zoneHour * 60 + zoneMinute) * zoneSign;
  return (utcMinutes + 1440) % 1440 === 1439;
}

function validDateTime(value: string, timezoneRequired: boolean): boolean {
  const separator = value.search(/[Tt]/);
  if (separator < 0 || /[Tt]/.test(value.slice(separator + 1))) return false;
  const date = value.slice(0, separator);
  const time = value.slice(separator + 1);
  return validDate(date) && validTime(time, timezoneRequired ? rfc3339Time : isoTime);
}

function validUri(value: string, absolute: boolean): boolean {
  if (!uriCharacters.test(value) || /%(?![\da-f]{2})/i.test(value)) return false;
  if (absolute && !/^[A-Za-z][A-Za-z\d+.-]*:/.test(value)) return false;
  if (!absolute && value.startsWith("//") && value.slice(2).split(/[/?#]/, 1)[0] === "") {
    try {
      new URL(`http://openapi.invalid${value.slice(2)}`);
      return !value.slice(2).includes("[") && !value.slice(2).includes("]");
    } catch {
      return false;
    }
  }
  const authority = value.match(/^[A-Za-z][A-Za-z\d+.-]*:\/\/([^/?#]*)/);
  if (authority) {
    const userInfo = authority[1].split("@").slice(0, -1).join("@");
    if (userInfo.includes("[") || userInfo.includes("]")) return false;
    const hostPort = authority[1].slice(authority[1].lastIndexOf("@") + 1);
    const host = hostPort.replace(/:\d*$/, "");
    // RFC 3986 parses dotted numeric hosts that are not valid IPv4 as reg-name.
    if (/^\d+(?:\.\d+){3}$/.test(host)) return true;
  }
  try {
    new URL(value, absolute ? undefined : "http://openapi.invalid");
    return true;
  } catch {
    return false;
  }
}

function validHostname(value: string): boolean {
  return /^(?=.{1,253}\.?$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[-0-9a-z]{0,61}[0-9a-z])?)*\.?$/i.test(
    value,
  );
}

function validIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function validIpv6(value: string): boolean {
  if (
    !value.includes(":") ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x20 || code === 0x7f;
    })
  )
    return false;
  try {
    return new URL(`http://[${value}]/`).hostname.length > 0;
  } catch {
    return false;
  }
}

function decodePointerFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return "\u0000";
  }
}
