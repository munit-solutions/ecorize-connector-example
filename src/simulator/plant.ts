// The rows the simulator writes into the meter database: the locations, meters and registers of a metalworking plant
// in northern Germany. Their names are the plant's own, so they're German. The ids are the plant's keys: location
// codes, meter numbers (the Zählernummer on the meter, after DIN 43863-5) and OBIS codes or register codes.

export interface LocationRow {
  id: string;
  parent_id: string | null;
  name: string;
  kind: "site" | "building" | "distribution_board" | null;
}

export interface MeterRow {
  id: string;
  location_id: string | null;
  name: string;
  medium: string | null;
  manufacturer: string | null;
  serial_number: string | null;
  ct_ratio: number | null;
  rated_current: number | null;
  calibrated: 0 | 1;
  calibration_due: string | null; // YYYY-MM-DD
  installed_at: string | null; // ISO 8601 timestamp with an offset
  reading_interval: number;
  status: "online" | "offline";
  status_message: string | null;
}

export interface RegisterRow {
  meter_id: string;
  id: string;
  name: string;
  unit: string | null;
  kind: "cumulative" | "per_period" | "average";
  /**
   * How the values came about: read from the meter, estimated, or calculated from other values. null where the meter
   * system doesn't know.
   */
  origin: "measured" | "estimated" | "calculated" | null;
  obis_code: string | null;
}

export const meterIds = {
  main: "1LGZ0071234561",
  hall1: "1EMH0010482201",
  hall2: "1EMH0010482202",
  compressors: "1EMH0010482203",
  office: "1ESY1160093315",
  canteen: "1ESY1160093316",
  air: "DLZ-VM-01",
  gas: "7ELS0004418093",
  weather: "WST-01",
  production: "BDE-H1",
  portable: "MK-02",
  lighting: "VZ-AB-01",
};

export const locations: LocationRow[] = [
  { id: "WN", parent_id: null, name: "Werk Nord", kind: "site" },
  {
    id: "WN-NSHV",
    parent_id: "WN",
    name: "Niederspannungshauptverteilung NSHV",
    kind: "distribution_board",
  },
  { id: "WN-H1", parent_id: "WN", name: "Halle 1", kind: "building" },
  {
    id: "WN-H1-UV12",
    parent_id: "WN-H1",
    name: "Unterverteilung UV 1.2",
    kind: "distribution_board",
  },
  // A room, which has no kind in the database.
  {
    id: "WN-H1-DLZ",
    parent_id: "WN-H1",
    name: "Druckluftzentrale",
    kind: null,
  },
  { id: "WN-H2", parent_id: "WN", name: "Halle 2", kind: "building" },
  {
    id: "WN-VW",
    parent_id: "WN",
    name: "Verwaltungsgebäude",
    kind: "building",
  },
];

const electricityMeter = {
  medium: "Strom",
  calibrated: 1,
  reading_interval: 900,
  status: "online",
  status_message: null,
} as const;

export const meters: MeterRow[] = [
  {
    ...electricityMeter,
    id: meterIds.main,
    location_id: "WN-NSHV",
    name: "Hauptzähler Einspeisung",
    manufacturer: "Landis+Gyr",
    serial_number: "71234561",
    ct_ratio: 200,
    rated_current: 5,
    calibration_due: "2029-12-31",
    installed_at: "2019-11-26T08:15:00+01:00",
  },
  {
    ...electricityMeter,
    id: meterIds.hall1,
    location_id: "WN-H1-UV12",
    name: "Halle 1 Fertigung",
    manufacturer: "EMH metering",
    serial_number: "10482201",
    ct_ratio: 120,
    rated_current: 5,
    calibration_due: "2027-12-31",
    installed_at: "2021-03-09T10:40:00+01:00",
  },
  {
    ...electricityMeter,
    id: meterIds.hall2,
    location_id: "WN-H2",
    name: "Halle 2 Montage",
    manufacturer: "EMH metering",
    serial_number: "10482202",
    ct_ratio: 80,
    rated_current: 5,
    calibration_due: "2027-12-31",
    installed_at: "2021-03-09T14:05:00+01:00",
  },
  {
    ...electricityMeter,
    id: meterIds.compressors,
    location_id: "WN-H1-DLZ",
    name: "Druckluftstation Kompressoren",
    manufacturer: "EMH metering",
    serial_number: "10482203",
    ct_ratio: 40,
    rated_current: 5,
    calibration_due: "2026-12-31",
    installed_at: "2018-07-17T09:30:00+02:00",
  },
  {
    ...electricityMeter,
    id: meterIds.office,
    location_id: "WN-VW",
    name: "Verwaltungsgebäude",
    manufacturer: "EasyMeter",
    serial_number: "60093315",
    ct_ratio: 1,
    rated_current: 60,
    calibration_due: "2031-12-31",
    installed_at: "2023-05-22T11:20:00+02:00",
  },
  {
    // Deliberately faulty: the connector reports this meter's mappings as failed, with its status message.
    ...electricityMeter,
    id: meterIds.canteen,
    location_id: "WN-VW",
    name: "Kantine (Funkmodul gestört)",
    manufacturer: "EasyMeter",
    serial_number: "60093316",
    ct_ratio: 1,
    rated_current: 60,
    calibration_due: "2031-12-31",
    installed_at: "2023-05-22T13:45:00+02:00",
    status: "offline",
    status_message:
      "Das Funkmodul des Zählers antwortet nicht. Ein Servicetechniker ist beauftragt.",
  },
  {
    id: meterIds.air,
    location_id: "WN-H1-DLZ",
    name: "Druckluft Netzeinspeisung",
    medium: "Druckluft",
    manufacturer: "CS Instruments",
    serial_number: "40812277",
    ct_ratio: null,
    rated_current: null,
    // A flow meter for compressed air doesn't have to be calibrated.
    calibrated: 0,
    calibration_due: null,
    installed_at: "2020-02-04T07:50:00+01:00",
    reading_interval: 900,
    status: "online",
    status_message: null,
  },
  {
    // Read once a day, at midnight. The reading only reaches the database the next morning at 06:00.
    id: meterIds.gas,
    location_id: "WN",
    name: "Gaszähler Heizung",
    medium: "Erdgas",
    manufacturer: "Elster",
    serial_number: "04418093",
    ct_ratio: null,
    rated_current: null,
    calibrated: 1,
    calibration_due: "2032-12-31",
    installed_at: "2022-10-12T09:10:00+02:00",
    reading_interval: 86400,
    status: "online",
    status_message: null,
  },
  {
    id: meterIds.weather,
    location_id: "WN-VW",
    name: "Wetterstation Dach",
    medium: null,
    manufacturer: null,
    serial_number: null,
    ct_ratio: null,
    rated_current: null,
    calibrated: 0,
    calibration_due: null,
    installed_at: "2024-04-16T15:30:00+02:00",
    reading_interval: 3600,
    status: "online",
    status_message: null,
  },
  {
    // The production data terminal (Betriebsdatenerfassung) of hall 1, which counts the good parts.
    id: meterIds.production,
    location_id: "WN-H1",
    name: "BDE-Terminal Halle 1",
    medium: null,
    manufacturer: null,
    serial_number: null,
    ct_ratio: null,
    rated_current: null,
    calibrated: 0,
    calibration_due: null,
    installed_at: "2024-09-03T08:00:00+02:00",
    reading_interval: 900,
    status: "online",
    status_message: null,
  },
  {
    // A portable power logger, which has no location of its own. For now it measures the dust extraction of hall 2.
    id: meterIds.portable,
    location_id: null,
    name: "Messkoffer 2 – Absauganlage Halle 2",
    medium: "Strom",
    manufacturer: null,
    serial_number: "2219-0042",
    ct_ratio: null,
    rated_current: null,
    calibrated: 0,
    calibration_due: null,
    installed_at: null,
    reading_interval: 900,
    status: "online",
    status_message: null,
  },
  {
    // A virtual meter: the outdoor lighting of the yard has no meter of its own, so the meter system estimates what it
    // uses from its connected load and the hours of darkness.
    id: meterIds.lighting,
    location_id: "WN",
    name: "Außenbeleuchtung Hof (virtueller Zähler)",
    medium: "Strom",
    manufacturer: null,
    serial_number: null,
    ct_ratio: null,
    rated_current: null,
    calibrated: 0,
    calibration_due: null,
    installed_at: "2024-01-15T10:00:00+01:00",
    reading_interval: 900,
    status: "online",
    status_message: null,
  },
];

const energyRegisters = (meterId: string): RegisterRow[] => [
  {
    meter_id: meterId,
    id: "1-0:1.8.0",
    name: "Wirkarbeit Bezug",
    unit: "kWh",
    kind: "cumulative",
    origin: "measured",
    obis_code: "1-0:1.8.0",
  },
  {
    meter_id: meterId,
    id: "1-0:1.29.0",
    name: "Wirkarbeit Bezug je 15 Minuten",
    unit: "kWh",
    kind: "per_period",
    origin: "measured",
    obis_code: "1-0:1.29.0",
  },
];

const averagePower = (meterId: string): RegisterRow => ({
  meter_id: meterId,
  id: "1-0:1.4.0",
  name: "Wirkleistung (15-Minuten-Mittelwert)",
  unit: "kW",
  kind: "average",
  origin: "measured",
  obis_code: "1-0:1.4.0",
});

export const registers: RegisterRow[] = [
  ...energyRegisters(meterIds.main),
  averagePower(meterIds.main),
  {
    meter_id: meterIds.main,
    id: "1-0:13.7.0",
    name: "Leistungsfaktor cos φ (15-Minuten-Mittelwert)",
    unit: null,
    kind: "average",
    origin: "measured",
    obis_code: "1-0:13.7.0",
  },
  ...energyRegisters(meterIds.hall1),
  ...energyRegisters(meterIds.hall2),
  ...energyRegisters(meterIds.compressors),
  ...energyRegisters(meterIds.office),
  {
    meter_id: meterIds.canteen,
    id: "1-0:1.8.0",
    name: "Wirkarbeit Bezug",
    unit: "kWh",
    kind: "cumulative",
    origin: "measured",
    obis_code: "1-0:1.8.0",
  },
  {
    meter_id: meterIds.air,
    id: "V",
    name: "Volumen (Normzustand)",
    unit: "Nm³",
    kind: "cumulative",
    origin: "measured",
    obis_code: null,
  },
  {
    meter_id: meterIds.air,
    id: "Q",
    name: "Volumenstrom (15-Minuten-Mittelwert)",
    unit: "Nm³/h",
    kind: "average",
    origin: "measured",
    obis_code: null,
  },
  {
    meter_id: meterIds.gas,
    id: "7-0:3.0.0",
    name: "Volumen (Betriebszustand)",
    unit: "m³",
    kind: "cumulative",
    origin: "measured",
    obis_code: "7-0:3.0.0",
  },
  {
    // Worked out by the meter system from the gas volume of each day, with the calorific value and the gas law
    // conversion factor of the gas supplier.
    meter_id: meterIds.gas,
    id: "WAERMEMENGE",
    name: "Wärmemenge je Tag (berechnet)",
    unit: "kWh",
    kind: "per_period",
    origin: "calculated",
    obis_code: null,
  },
  {
    meter_id: meterIds.weather,
    id: "TA",
    name: "Außentemperatur (Stundenmittel)",
    unit: "°C",
    kind: "average",
    origin: "measured",
    obis_code: null,
  },
  {
    meter_id: meterIds.production,
    id: "GUT",
    name: "Gutteile je 15 Minuten",
    unit: "Stk",
    kind: "per_period",
    // The terminal hands over its counts without telling whether the machines counted them or workers typed them in.
    origin: null,
    obis_code: null,
  },
  averagePower(meterIds.portable),
  {
    meter_id: meterIds.lighting,
    id: "SCHAETZWERT",
    name: "Wirkarbeit je 15 Minuten (geschätzt)",
    unit: "kWh",
    kind: "per_period",
    origin: "estimated",
    obis_code: null,
  },
];
