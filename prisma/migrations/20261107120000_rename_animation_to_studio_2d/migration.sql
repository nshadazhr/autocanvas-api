-- The 2D animation studio is now called 2D Studio. Rename its tables and everything named after
-- them in place, so existing projects, scenes and ids are kept (no copy, no drop).

ALTER TABLE "AnimationProject" RENAME TO "Studio2dProject";
ALTER TABLE "AnimationScene" RENAME TO "Studio2dScene";

ALTER TABLE "Studio2dProject" RENAME CONSTRAINT "AnimationProject_pkey" TO "Studio2dProject_pkey";
ALTER TABLE "Studio2dScene" RENAME CONSTRAINT "AnimationScene_pkey" TO "Studio2dScene_pkey";
ALTER TABLE "Studio2dProject" RENAME CONSTRAINT "AnimationProject_userId_fkey" TO "Studio2dProject_userId_fkey";
ALTER TABLE "Studio2dScene" RENAME CONSTRAINT "AnimationScene_projectId_fkey" TO "Studio2dScene_projectId_fkey";

ALTER INDEX "AnimationProject_userId_idx" RENAME TO "Studio2dProject_userId_idx";
ALTER INDEX "AnimationScene_projectId_sortOrder_idx" RENAME TO "Studio2dScene_projectId_sortOrder_idx";

ALTER SEQUENCE "AnimationProject_id_seq" RENAME TO "Studio2dProject_id_seq";
ALTER SEQUENCE "AnimationScene_id_seq" RENAME TO "Studio2dScene_id_seq";

-- The web switch for this studio is now "enable2dStudio". Carry a saved value over so the studio
-- stays on or off as it was, and drop the old key.
UPDATE "Configuration"
SET "value" = CASE
		WHEN "value" ? 'enable2dStudio' THEN "value" - 'enableVideoStudio'
		ELSE ("value" - 'enableVideoStudio') || jsonb_build_object('enable2dStudio', "value" -> 'enableVideoStudio')
	END,
	"updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'app_settings' AND "value" ? 'enableVideoStudio';
