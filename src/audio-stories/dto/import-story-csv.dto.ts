import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class ImportStoryCsvDto {
	@IsString()
	@IsNotEmpty()
	csv: string;

	@IsOptional()
	@IsString()
	@MaxLength(120)
	title?: string;
}
