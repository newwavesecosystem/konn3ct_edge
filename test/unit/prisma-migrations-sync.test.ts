import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

describe('Prisma schema vs migrations sync (STD-RTC v1.2 recording columns)', () => {
  const repoRoot = path.resolve(__dirname, '../..');
  const migrationsDir = path.join(repoRoot, 'prisma', 'migrations');
  const schemaPath = path.join(repoRoot, 'prisma', 'schema.prisma');

  function readAllMigrationSql(): string {
    const entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
    let combined = '';
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sqlFile = path.join(migrationsDir, entry.name, 'migration.sql');
      if (fs.existsSync(sqlFile)) {
        combined += '\n' + fs.readFileSync(sqlFile, 'utf8');
      }
    }
    return combined;
  }

  function extractScalarFields(schemaContent: string, modelName: string): string[] {
    const modelRegex = new RegExp(`model\\s+${modelName}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm');
    const match = schemaContent.match(modelRegex);
    if (!match) return [];
    const body = match[1];
    const scalarTypes = new Set([
      'String',
      'Int',
      'Float',
      'Boolean',
      'DateTime',
      'Json',
      'BigInt',
      'Decimal',
      'Bytes',
    ]);
    const fields: string[] = [];
    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 2) continue;
      const fieldName = parts[0];
      const baseType = parts[1].replace(/[?\[\]]/g, '');
      if (scalarTypes.has(baseType)) {
        fields.push(fieldName);
      }
    }
    return fields;
  }

  it('includes migration SQL for every scalar column on Recording and RecordingSegment', () => {
    const schema = fs.readFileSync(schemaPath, 'utf8');
    const allSql = readAllMigrationSql();

    const recordingFields = extractScalarFields(schema, 'Recording');
    const segmentFields = extractScalarFields(schema, 'RecordingSegment');

    expect(recordingFields.length).toBeGreaterThan(0);
    expect(segmentFields.length).toBeGreaterThan(0);

    for (const field of recordingFields) {
      expect(
        allSql.includes(`"${field}"`),
        `Expected Recording column "${field}" to appear in prisma/migrations/*/migration.sql`
      ).toBe(true);
    }

    for (const field of segmentFields) {
      expect(
        allSql.includes(`"${field}"`),
        `Expected RecordingSegment column "${field}" to appear in prisma/migrations/*/migration.sql`
      ).toBe(true);
    }
  });

  it('contains idempotent migration for STD-RTC v1.2 recording columns', () => {
    const migrationPath = path.join(
      migrationsDir,
      '20261215000000_add_std_rtc_recording_fields',
      'migration.sql'
    );
    expect(fs.existsSync(migrationPath)).toBe(true);
    const sql = fs.readFileSync(migrationPath, 'utf8');
    for (const col of [
      'expectedDurationSec',
      'capturedDurationSec',
      'coveragePercent',
      'missingIntervals',
      'restartCount',
      'manifest',
      'sessionCorrelationId',
      'expectedDurationMs',
      'validationWarnings',
    ]) {
      expect(sql).toContain(`"${col}"`);
    }
  });
});
