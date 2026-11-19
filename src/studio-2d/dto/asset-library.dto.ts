import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';

export const IMAGE_ROLES = ['BACKGROUND', 'PROP'] as const;
export const ASSET_STATUSES = ['DRAFT', 'PUBLISHED', 'RETIRED'] as const;

export type ImageRole = (typeof IMAGE_ROLES)[number];

/** Multipart text fields of a picture upload. Tags arrive as one comma-separated string. */
export class UploadPictureDto {
	/** No longer asked by the editors (they place every picture the same way); missing is stored as `PROP`. */
	@IsOptional() @IsIn(IMAGE_ROLES) imageRole?: ImageRole;

	@IsString() @Length(1, 80) name!: string;

	/** Missing means the top level of the library. */
	@IsOptional() @IsUUID() folderId?: string;

	@IsOptional() @IsString() @Length(0, 400) tags?: string;
}

/**
 * Multipart text fields of an audio upload. Without a name, the file name is used. `durationMs` is the
 * length measured by the uploader's browser (lists only; it is never trusted for anything else).
 */
export class UploadAudioDto {
	@IsOptional() @IsString() @Length(0, 80) name?: string;

	/** Missing means the top level of the library. */
	@IsOptional() @IsUUID() folderId?: string;

	@IsOptional() @IsString() @Length(0, 400) tags?: string;

	@IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(21600000) durationMs?: number;
}

/** Rename or move a file. `folderId: null` moves it to the top level. */
export class UpdateAssetDto {
	@IsOptional() @IsString() @Length(1, 80) name?: string;

	@IsOptional() @IsIn(IMAGE_ROLES) imageRole?: ImageRole;

	@ValidateIf((_, value) => value !== null && value !== undefined) @IsUUID() folderId?: string | null;

	@IsOptional() @IsString() @Length(0, 400) tags?: string;
}

export class CreateFolderDto {
	@IsString() @Length(1, 60) name!: string;

	/** Missing or null means the top level of the library. */
	@ValidateIf((_, value) => value !== null && value !== undefined) @IsUUID() parentId?: string | null;
}

/** Rename or move a folder. `parentId: null` moves it to the top level. */
export class UpdateFolderDto {
	@IsOptional() @IsString() @Length(1, 60) name?: string;

	@ValidateIf((_, value) => value !== null && value !== undefined) @IsUUID() parentId?: string | null;
}
