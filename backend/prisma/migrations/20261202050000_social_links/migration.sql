-- Social profile links, admin-editable. Blank (the default) hides the link.
-- Constant defaults: metadata-only in Postgres 11+, no table rewrite.
ALTER TABLE "SiteConfig" ADD COLUMN "facebookUrl" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SiteConfig" ADD COLUMN "youtubeUrl" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SiteConfig" ADD COLUMN "linkedinUrl" TEXT NOT NULL DEFAULT '';
