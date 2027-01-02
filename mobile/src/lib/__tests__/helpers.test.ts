import { chapterCount } from '../books';
import { config, readConfig } from '../config';
import { greeting, todayLabel } from '../greeting';

// Hoisted above the imports by babel-jest.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: { appEnv: 'staging', webUrl: 'https://w.test', apiUrl: 'https://a.test/api/v1' } } },
}));

describe('chapterCount', () => {
  const item = (level: number) => ({ id: String(Math.random()), title: 't', level });
  it('counts top-level chapters only', () => {
    expect(chapterCount({ toc_items: [] })).toBe('No chapters yet');
    expect(chapterCount({ toc_items: [item(1), item(2)] })).toBe('1 chapter');
    expect(chapterCount({ toc_items: [item(1), item(1), item(2), item(1)] })).toBe('3 chapters');
  });
});

describe('greeting', () => {
  const at = (hour: number) => new Date(2027, 0, 12, hour);
  it('uses the time of day and the first name', () => {
    expect(greeting('Dana Reyes', at(8))).toBe('Good morning, Dana');
    expect(greeting('  Dana  ', at(13))).toBe('Good afternoon, Dana');
    expect(greeting('Dana', at(19))).toBe('Good evening, Dana');
  });
  it('leaves the name out when the account has none', () => {
    expect(greeting('', at(8))).toBe('Good morning');
    expect(greeting(undefined, at(8))).toBe('Good morning');
  });
  it('labels the day', () => {
    expect(todayLabel(new Date(2027, 0, 12), 'en-GB')).toBe('Tuesday 12 January');
  });
});

describe('readConfig', () => {
  it('is what the build carries', () => {
    expect(config.webUrl).toBe('https://w.test');
  });
  it('reads what app.config.ts put in the build', () => {
    expect(readConfig({ appEnv: 'staging', webUrl: 'https://w', apiUrl: 'https://a/api/v1' })).toEqual({
      appEnv: 'staging',
      webUrl: 'https://w',
      apiUrl: 'https://a/api/v1',
    });
  });
  it('refuses a build with no configuration', () => {
    expect(() => readConfig(undefined)).toThrow('no app configuration');
    expect(() => readConfig({ appEnv: 'staging' })).toThrow('no app configuration');
  });
});
