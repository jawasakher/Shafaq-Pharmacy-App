import { IsOptional, IsString } from 'class-validator';

export class AssignConsultationDto {
  // Owners must select an authorized pharmacist; pharmacists may claim only for themselves.
  @IsOptional()
  @IsString()
  pharmacistId?: string;
}
