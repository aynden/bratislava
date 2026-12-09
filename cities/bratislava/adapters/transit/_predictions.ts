import type { AdapterContext } from '../../../../server/src/core/adapter.ts';
import { scheduledDepartures } from './dpb-scheduled.ts';

/** Engine /api/predictions?stop=<stopCode> hook: returns upcoming scheduled DPB departures from the loaded GTFS feed. */
export const PREDICTIONS = {
  adapter: 'dpb-scheduled',
  run: async (_ctx: AdapterContext, stop: string) => scheduledDepartures(stop),
};
