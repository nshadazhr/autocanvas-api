-- 2D Studio projects are now saved like 3D Studio projects: the whole project is one JSON document
-- with a revision number, so saves can detect a copy changed somewhere else. Existing scenes move
-- into that document (name and length, in their order); the project ids are kept.

-- The old editor never saved scene canvas data. If a row has some anyway, stop here so nothing is
-- dropped without a person looking at it first.
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "Studio2dScene" WHERE "canvasData" IS NOT NULL) THEN
		RAISE EXCEPTION '2D Studio migration stopped: some Studio2dScene rows have canvasData, which this migration cannot convert. Back those rows up and clear canvasData, then deploy again.';
	END IF;
END $$;

ALTER TABLE "Studio2dProject"
	ADD COLUMN "aspectRatio" TEXT NOT NULL DEFAULT '16:9',
	ADD COLUMN "document" JSONB,
	ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;

-- Every old resolution (1280x720, 1920x1080, 3840x2160) is 16:9, so the column default fits them all.
-- Names are trimmed to the 80 characters the document allows; lengths become seconds from 1 to 600.
-- "updatedAt" is left alone so the project list keeps its order.
UPDATE "Studio2dProject" AS project
SET "document" = jsonb_build_object(
	'version', 1,
	'scenes', COALESCE(
		(
			SELECT jsonb_agg(
				jsonb_build_object(
					'id', 'scene_' || scene."id",
					'name', CASE
						WHEN btrim(scene."name") = '' THEN 'Scene ' || scene."position"
						ELSE btrim(left(btrim(scene."name"), 80))
					END,
					'duration', round(LEAST(GREATEST(scene."durationMs", 1000), 600000) / 1000.0, 3)
				)
				ORDER BY scene."position"
			)
			FROM (
				SELECT
					"id",
					"name",
					"durationMs",
					row_number() OVER (ORDER BY "sortOrder", "id") AS "position"
				FROM "Studio2dScene"
				WHERE "projectId" = project."id"
			) AS scene
		),
		jsonb_build_array(jsonb_build_object('id', 'scene_1', 'name', 'Scene 1', 'duration', 5))
	)
);

ALTER TABLE "Studio2dProject" ALTER COLUMN "document" SET NOT NULL;

ALTER TABLE "Studio2dProject"
	DROP COLUMN "width",
	DROP COLUMN "height",
	DROP COLUMN "fps";

DROP TABLE "Studio2dScene";

DROP INDEX "Studio2dProject_userId_idx";
CREATE INDEX "Studio2dProject_userId_updatedAt_idx" ON "Studio2dProject"("userId", "updatedAt");
