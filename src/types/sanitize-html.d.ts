declare module "sanitize-html" {
  interface IOptions {
    allowedTags?: string[] | false;
    allowedAttributes?: Record<string, Array<string | { name: string; multiple?: boolean; values: string[] }>> | false;
    allowedSchemes?: string[];
    allowedSchemesByTag?: Record<string, string[]>;
    allowedSchemesAppliedToAttributes?: string[];
    allowProtocolRelative?: boolean;
    enforceHtmlBoundary?: boolean;
    disallowedTagsMode?: "discard" | "escape" | "recursiveEscape";
    transformTags?: Record<string, string | ((tagName: string, attribs: Record<string, string | undefined>) => { tagName: string; attribs: Record<string, string | undefined>; text?: string })>;
    [key: string]: unknown;
  }

  interface SanitizeHtml {
    (dirty: string, options?: IOptions): string;
    defaults: {
      allowedTags: string[];
      allowedAttributes: Record<string, string[]>;
      allowedSchemes: string[];
      allowedSchemesByTag: Record<string, string[]>;
      allowedSchemesAppliedToAttributes: string[];
      allowProtocolRelative: boolean;
      enforceHtmlBoundary: boolean;
      disallowedTagsMode: "discard" | "escape" | "recursiveEscape";
    };
  }

  const sanitizeHtml: SanitizeHtml;
  export default sanitizeHtml;
}
