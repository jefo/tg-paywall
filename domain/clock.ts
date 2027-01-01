export interface Clock {
	now(): Date;
}

export class SystemClock implements Clock {
	now(): Date {
		return new Date();
	}
}

export class ManualClock implements Clock {
	private currentMs: number;

	constructor(initial: Date | string | number = "2026-06-01T10:00:00.000Z") {
		this.currentMs = new Date(initial).getTime();
	}

	now(): Date {
		return new Date(this.currentMs);
	}

	advanceMs(ms: number): Date {
		this.currentMs += ms;
		return this.now();
	}

	advanceSeconds(seconds: number): Date {
		return this.advanceMs(seconds * 1000);
	}

	advanceDays(days: number): Date {
		return this.advanceMs(days * 24 * 60 * 60 * 1000);
	}

	set(date: Date | string | number): Date {
		this.currentMs = new Date(date).getTime();
		return this.now();
	}
}
