import { CachedRepository } from './data/cached-repository';
import { ListPage } from './ui/list-page';

new ListPage(new CachedRepository()).render().then(console.log);
