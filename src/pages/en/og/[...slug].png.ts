import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection } from "astro:content";
import { buildSectionSlugPaths } from "@utils/posts";
import { buildOgImageResponse } from "@utils/og-image";

export const prerender = true;

export const getStaticPaths: GetStaticPaths = async () => {
  const allPosts = await getCollection("blog", ({ data }) => data.published !== false);
  return buildSectionSlugPaths(allPosts, "blog");
};

export const GET: APIRoute = async ({ props, site }) => {
  const { translationKey } = props as { translationKey: string };
  return buildOgImageResponse(translationKey, "en", site);
};
