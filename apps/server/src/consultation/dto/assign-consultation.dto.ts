import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class AssignConsultationDto {
  // Owners must select an authorized pharmacist; pharmacists may claim only for themselves.
  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  pharmacistId?: string;
}
