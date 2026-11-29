import { IsIn, IsInt, IsObject, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { ASPECT_RATIOS } from '../project-document.js';

export class CreateProjectDto {
	@IsString() @Length(1, 80) name!: string;

	@IsIn(ASPECT_RATIOS) aspectRatio!: (typeof ASPECT_RATIOS)[number];
}

export class RenameProjectDto {
	@IsString() @Length(1, 80) name!: string;
}

/** A whole-document save. `revision` is the revision the editor started from. */
export class SaveProjectDto {
	@IsOptional() @IsString() @Length(1, 80) name?: string;

	@IsOptional() @IsIn(ASPECT_RATIOS) aspectRatio?: (typeof ASPECT_RATIOS)[number];

	@IsObject() document!: Record<string, unknown>;

	@IsInt() @Min(1) @Max(2147483647) revision!: number;
}
