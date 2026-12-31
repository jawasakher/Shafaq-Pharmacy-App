import { IsString, Matches, MaxLength } from 'class-validator';

export class SendMessageDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(5000)
  content!: string;
}
