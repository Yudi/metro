import { Module, type Type } from '@nestjs/common';
import { DEFAULT_CITY, SAO_PAULO_CITY, type SupportedCityId } from '@metro/shared/cities';
import { SaoPauloTransitModule } from './sp/sp-transit.module';

// Keep the Nest module graph separate from the configuration used by pure helpers.
const cityModules: Record<SupportedCityId, Type> = {
  [SAO_PAULO_CITY.id]: SaoPauloTransitModule,
};
const selectedModule = cityModules[DEFAULT_CITY.id];

@Module({ imports: [selectedModule], exports: [selectedModule] })
export class TransitModule {}
