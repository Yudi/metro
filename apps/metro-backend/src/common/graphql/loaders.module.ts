import { Module } from '@nestjs/common';
import { LoadersService } from './loaders.service';
import { TransitModule } from '../../cities/transit.module';

@Module({
  providers: [LoadersService],
  imports: [TransitModule],
  exports: [LoadersService],
})
export class LoadersModule {}
