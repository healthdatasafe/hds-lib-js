import * as settings from './settings.ts';
import { pryv, getPryvDefaultTimeouts } from './patchedPryv.ts';

// makes Pryv service aware of default serviceUrl
// Its own calls (service info, login) and the connections it creates use the default API timeout
// (PRYV_DEFAULT_TIMEOUTS.api, B-2026-12-04-4); `options.timeoutMs` reads the default in force at each call.
export class HDSService extends pryv.Service {
  constructor (serviceInfoUrl?: string, serviceCustomizations?: any) {
    serviceInfoUrl = serviceInfoUrl || settings.getServiceInfoURL();
    const options = { signal: null, get timeoutMs () { return getPryvDefaultTimeouts().api; } };
    super(serviceInfoUrl, serviceCustomizations, options);
  }
}
