import { testDatabase } from '../../platform/lib/test-database.js';
import { noticeServiceSuite } from '../testing/notice-service-suite.js';

noticeServiceSuite(() => testDatabase());
