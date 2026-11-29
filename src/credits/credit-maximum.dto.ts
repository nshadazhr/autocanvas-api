import { IsInt, IsOptional, Max, Min } from 'class-validator';
export class CreditMaximumDto {
	@IsOptional() @IsInt() @Min(0) @Max(2000000000) maxCredits?: number;
}
