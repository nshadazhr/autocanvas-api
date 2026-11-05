import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

export const ASSET_TYPES = ['CHARACTER', 'ANIMATION', 'PROP', 'ENVIRONMENT'] as const;
export const ASSET_PLACEMENTS = ['scene', 'attachable', 'both'] as const;

/** Multipart text fields of an asset upload. Tags arrive as one comma-separated string. */
export class CreateAssetDto {
	@IsIn(ASSET_TYPES) type!: (typeof ASSET_TYPES)[number];

	@IsString() @Length(1, 80) name!: string;

	@IsOptional()
	@Matches(/^[a-z0-9][a-z0-9_]{0,59}$/, { message: 'slug must be lowercase letters, digits and underscores' })
	slug?: string;

	@IsOptional() @IsString() @Length(1, 40) category?: string;

	@IsOptional() @IsString() @Length(0, 400) tags?: string;

	@IsOptional() @IsIn(ASSET_PLACEMENTS) placement?: (typeof ASSET_PLACEMENTS)[number];
}
