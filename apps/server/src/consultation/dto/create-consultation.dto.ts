import {
  IsInt,
  IsOptional,
  IsString,
  Min,
  Max,
  MaxLength,
  Matches,
} from 'class-validator';

export class CreateConsultationDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(5000)
  symptoms!: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  duration!: string;

  @IsInt()
  @Min(0)
  @Max(130)
  age!: number;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  currentMedications?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  allergies?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  additionalDetails?: string;

  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  pharmacyId?: string;
}
