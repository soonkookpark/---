// 역 이름 맞추기: 출처마다 "서울역"/"서울", "총신대입구(이수)"/"이수"처럼 다르게 적는다.
const ALIAS = { 이수: '총신대입구' }; // 4호선 총신대입구와 7호선 이수는 실시간 API에서 한 역
export const norm = s => {
  const n = String(s).replace(/\(.*?\)/g, '').replace(/[\s·.]/g, '').replace(/(?<=..)역$/, '');
  return ALIAS[n] || n;
};
// 실시간 도착 API가 괄호까지 붙은 이름만 받는 역
export const RT_NAME = { 총신대입구: '총신대입구(이수)' };
