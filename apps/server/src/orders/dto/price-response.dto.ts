import { IsIn, IsOptional } from 'class-validator';

export class PriceResponseDto {
    @IsIn(['ACCEPT', 'REJECT'])
    decision!: 'ACCEPT' | 'REJECT';

    @IsOptional()
    @IsIn(['NEW_LIRA'])
    currencyUnit?: 'NEW_LIRA';
}
