import { Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class CourseService<T extends { id: number }> {
    private readonly label = `courses: ${1 > 0 ? 'some' : 'none'}`;

    constructor(
        private readonly http: HttpClient,
        private readonly account: AccountService,
        private readonly storage: StorageService,
        private readonly translate: TranslateService,
        private readonly alerts: AlertService,
        private readonly router: Router,
        private readonly profile: ProfileService,
    ) {}

    find<K extends keyof T>(items: T[], key: K, value: T[K]): T | undefined {
        for (const item of items) {
            if (item[key] === value && value !== undefined) {
                return item;
            }
        }
        return undefined;
    }

    titles(items: T[]): string[] {
        return items.map((item) => `#${item.id}`);
    }
}
