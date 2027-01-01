import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class MedicationSafetyReviewDto {
    @IsIn(['UNVERIFIED', 'NON_PRESCRIPTION', 'PRESCRIPTION_REQUIRED', 'NOT_PERMITTED'])
    decision!: 'UNVERIFIED' | 'NON_PRESCRIPTION' | 'PRESCRIPTION_REQUIRED' | 'NOT_PERMITTED';

    @IsInt()
    @Min(0)
    @Max(2147483646)
    expectedRevision!: number;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    productName?: string;

    @IsOptional()
    @IsString()
    @MaxLength(100)
    strength?: string;

    @IsOptional()
    @IsString()
    @MaxLength(100)
    dosageForm?: string;

    @IsOptional()
    @IsString()
    @MaxLength(100)
    packageDescription?: string;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    evidenceReference?: string;
}
